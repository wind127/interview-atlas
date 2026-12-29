// All fixtures, browser storage and downloads belong to this test run.
const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright");

async function check(){
  const work=fs.mkdtempSync(path.join(os.tmpdir(),"atlas-note-sync-"));
  const file=name=>path.join(work,name);
  fs.mkdirSync(file("in"));
  fs.writeFileSync(file("in/synthetic.txt"),"Q: Why?\nA: To measure the sample.");
  execFileSync(process.env.PYTHON || "python",["-m","interview_atlas","build",file("in"),"-o",file("out")]);
  const html=fs.readFileSync(file("out/index.html"),"utf8");
  const source=(name,revision="a",quote="One",order="ABCDE",sameTitle=false)=>{
    fs.writeFileSync(file(name),html.replace(/(<script type="application\/json" id="atlas">)(.*?)(<\/script>)/s,
      (_,before,json,after)=>{
        const data=JSON.parse(json);
        data.sessions[0].revision=revision.repeat(64);
        data.sessions[0].name="Source "+revision;
        data.legacy={overview:{panels:Array.from(order,id=>({id,title:sameTitle?"Shared":"Panel "+id,text:quote+" "+id}))}};
        return before+JSON.stringify(data).replace(/</g,"\\u003c")+after;
      }));
  };
  const browser=await chromium.launch({executablePath:process.env.ATLAS_BROWSER || undefined,headless:true,
    args:["--disable-background-networking","--disable-sync","--mute-audio"]});
  try{
    const context=await browser.newContext({acceptDownloads:true,viewport:{width:1460,height:850}});
    const errors=[];
    context.setDefaultTimeout(7000);
    await context.route(/^https?:/,route=>{errors.push("External request");return route.abort()});
    context.on("page",page=>page.on("pageerror",error=>errors.push(error.message)));
    const tab=async()=>{
      const p=await context.newPage();
      const click=(name,scope=".ov")=>p.locator(scope).getByRole("button",{name,exact:true}).first().click();
      const open=async name=>{
        await p.goto(pathToFileURL(file(name)).href);
        await p.locator('#rail [data-mode="overview"]').click();
        if(await p.locator("html").getAttribute("lang")==="zh-CN") await p.click("#translate");
        assert.equal(await p.locator("html").getAttribute("lang"),"en");
      };
      const input=text=>p.fill("#editor textarea",text);
      const edit=async(text,label="Add comment")=>{await click(label);await input(text)};
      const save=async()=>{await click("Save","#editor");await p.locator("#editor").waitFor({state:"hidden"})};
      const add=async text=>{await edit(text);await save()};
      const discard=async()=>{await click("Cancel","#editor");await click("Discard","#confirm")};
      const download=async()=>{
        const [d]=await Promise.all([p.waitForEvent("download"),click("Export notes JSON")]);
        return JSON.parse(fs.readFileSync(await d.path(),"utf8"));
      };
      const upload=data=>p.locator(".ov input[type=file]").setInputFiles({
        name:"backup.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(data))
      });
      const list=async()=> (await download()).notes.map(n=>n.note).sort();
      const confirm=async()=>{
        await click("Import","#confirm");
        await p.locator(".ov[aria-busy=true]").waitFor({state:"detached"});
      };
      const replies=async()=>{
        await p.locator(".ovBar>.ovPrimary").click();
        const normal=await p.inputValue("#reader textarea");
        await p.selectOption("#reader select","alternate");
        const classic=await p.inputValue("#reader textarea");
        await p.keyboard.press("Escape");
        return {normal,classic};
      };
      return {p,open,add,click,edit,input,save,discard,download,upload,list,replies,
        preview:p.locator("#confirm[open] .confirmText"),confirm};
    };
    const a=await tab(),b=await tab();
    const run=async(name,test)=>{
      try{await test();console.log("Passed",name)}
      catch(error){console.error(name,error);process.exitCode=1}
    };
    const both=async name=>{source(name);await a.open(name);await b.open(name)};
    await run("preferences and independent writes",async()=>{
      await both("shared.html");
      await a.add("First");
      await b.click("Annotate");
      await b.p.getByLabel("Theme",{exact:true}).selectOption("blueprint");
      await a.open("shared.html");
      assert.deepEqual(await a.list(),["First"]);
      await Promise.all([a.add("Left"),b.add("Right")]);
      await b.open("shared.html");
      assert.deepEqual(await b.list(),["First","Left","Right"]);
      await a.edit("Temporary","Edit");
      await b.add("Saved elsewhere");
      await a.discard();
      await b.open("shared.html");
      assert.deepEqual(await b.list(),["First","Left","Right","Saved elsewhere"]);
      await a.click("Delete");await a.click("Delete","#confirm");
      await b.add("Later");
      // Let both tabs write concurrently, then reopen only after deletion is visible.
      await a.p.locator(".ovNote").getByText("First",{exact:true}).waitFor({state:"detached"});
      await b.open("shared.html");
      assert.deepEqual(await b.list(),["Later","Left","Right","Saved elsewhere"]);
    });
    await run("stale edit, rollback and delete",async()=>{
      await both("edit.html");
      await a.add("Original");
      await b.open("edit.html");
      await b.click("Edit");
      await a.edit("Changed","Edit");await a.save();
      await b.input("My version");
      await b.click("Save","#editor");
      assert.match(await b.preview.innerText(),/another tab/i);
      await b.click("Save a copy","#confirm");
      await a.open("edit.html");
      assert.deepEqual(await a.list(),["Changed","My version"]);
      await a.click("Delete");
      await b.edit("Newer","Edit");await b.save();
      await a.click("Delete","#confirm");
      await a.open("edit.html");
      assert.deepEqual(await a.list(),["My version","Newer"]);
      await a.edit("Draft","Edit");
      await b.open("edit.html");
      await b.edit("Final","Edit");await b.save();
      await a.discard();
      await b.open("edit.html");
      assert.deepEqual(await b.list(),["Final","My version"]);
    });
    await run("older cache and source identity",async()=>{
      source("identity.html");
      await a.open("identity.html");
      await a.add("Only source A");
      const data=await a.download();
      const {archiveIdentity,...weak}=data;
      source("identity.html","b");
      await a.open("identity.html");
      assert.deepEqual(await a.list(),[]);
      await a.upload(data);
      await a.p.locator(".ovStatus").getByText("Invalid",{exact:false}).waitFor();
      assert.deepEqual(await a.list(),[]);
      await a.upload(weak);
      assert.match(await a.preview.innerText(),/source.*Preview.*Only source A/i);
      await a.click("Cancel","#confirm");
      source("upgrade.html");
      await a.open("upgrade.html");
      await a.p.evaluate(data=>localStorage.setItem("interview-atlas:notes:v1:"+location.pathname+":"+data.archiveIds,JSON.stringify(data)),weak);
      await a.open("upgrade.html");
      assert.deepEqual(await a.list(),[]);
      await a.click("Review saved notes");
      assert.match(await a.preview.innerText(),/source.*Preview.*Only source A/i);
      await a.confirm();
      assert.match(await a.p.locator(".ovNote").innerText(),/Only source A/);
      await a.open("upgrade.html");
      assert.deepEqual(await a.list(),["Only source A"]);
      assert(await a.p.evaluate(id=>localStorage.getItem("interview-atlas:notes:v1:"+location.pathname+":"+id),weak.archiveIds));
    });
    await run("import preview invalidated by a concurrent edit",async()=>{
      await both("preview.html");
      await a.add("Backup");
      const saved=await a.download();
      await a.edit("Local","Edit");await a.save();
      await a.upload(saved);
      assert.match(await a.preview.innerText(),/conflict/i);
      await a.p.selectOption("#confirm select","incoming");
      await b.add("While previewing");
      await a.confirm();
      assert.match(await a.p.locator(".ovStatus").innerText(),/Nothing was imported/);
      assert.deepEqual(await a.list(),["Local","While previewing"]);
    });
    await run("versions in either order and duplicate backups",async()=>{
      source("versions.html");
      await a.open("versions.html");
      await a.add("First");
      const first=await a.download();
      await a.edit("Second","Edit");await a.save();
      const second=await a.download();
      for(const [i,[x,y]] of [[first,second],[second,first]].entries()){
        const name="order-"+i+".html";
        source(name);
        await b.open(name);
        await b.upload(x);await b.confirm();
        await b.upload(y);
        const preview=await b.preview.innerText();
        assert.match(preview,/conflict/i);assert.match(preview,/First/);assert.match(preview,/Second/);
        assert.doesNotMatch(preview,/Add 0 /);
        await b.p.selectOption("#confirm select","both");await b.confirm();
        await b.open(name);
        for(const backup of [x,y,await b.download()]){
          await b.upload(backup);
          assert.match(await b.preview.innerText(),/Add 0 /);
          assert.doesNotMatch(await b.preview.innerText(),/conflict/i);
          await b.confirm();
          assert.deepEqual(await b.list(),["First","Second"]);
        }
      }
      // One anonymous entry can account for only one newly identified copy,
      // including when the two IDs arrive in different files.
      source("adopt.html");
      await b.open("adopt.html");
      const anonymous={...first,notes:first.notes.map(({id,...n})=>n)};
      const independent={...first,notes:first.notes.map(n=>({...n,id:"f".repeat(32)}))};
      for(const backup of [anonymous,first,independent,anonymous,first,independent]){
        await b.upload(backup);await b.confirm();
      }
      assert.deepEqual((await b.download()).notes.map(n=>n.id),[first.notes[0].id,independent.notes[0].id]);
      source("combined.html");
      await b.open("combined.html");
      await b.upload(first);await b.confirm();
      await b.upload(second);await b.p.selectOption("#confirm select","both");await b.confirm();
      const combined=await b.download();
      // A retained alternate still represents its original version after deletion.
      await b.click("Delete",".ovNote");await b.click("Delete","#confirm");
      await b.p.locator(".ov[aria-busy=true]").waitFor({state:"detached"});
      assert.deepEqual(await b.list(),["Second"]);
      await b.upload(second);assert.match(await b.preview.innerText(),/Add 0 /);await b.confirm();
      assert.deepEqual(await b.list(),["Second"]);
      for(const choice of ["both","incoming","local"]){
        const name="crossed-"+choice+".html";
        source(name);await b.open(name);
        await b.upload(second);await b.confirm();
        await b.upload(combined);await b.p.selectOption("#confirm select",choice);await b.confirm();
        assert.deepEqual(await b.list(),choice==="local"?["Second"]:["First","Second"]);
        if(choice!=="local"){
          await b.upload(combined);assert.match(await b.preview.innerText(),/Add 0 /);await b.confirm();
          assert.deepEqual(await b.list(),["First","Second"]);
        }
      }
      for(const choice of ["local","incoming"]){
        source(choice+".html");
        await b.open(choice+".html");
        await b.upload(first);await b.confirm();
        await b.upload(second);await b.p.selectOption("#confirm select",choice);await b.confirm();
        assert.deepEqual(await b.list(),[choice==="local"?"First":"Second"]);
      }
    });
    await run("stable original panel identity, missing IDs and manual recovery",async()=>{
      source("reordered.html");
      await a.open("reordered.html");
      await a.add("From A");
      const first=await a.download();
      assert.equal(first.notes[0].panelId,"A");
      // Both on-disk replacement and file import must ignore the old ordinal.
      source("reordered.html","a","One","CBADE",true);
      await a.open("reordered.html");
      assert.match((await a.replies()).classic,/A · Shared.*From A/s);
      assert.equal(await a.p.locator(".ovBody").nth(2).locator(".ovNote").count(),1);
      for(const order of ["CBADE","XCBADE","ACE"]){
        const name="inserted-"+order+".html";
        source(name,"a","One",order,true);
        await b.open(name);await b.upload(first);await b.confirm();
        const second=await b.download();
        assert.equal(second.notes[0].panel,order.indexOf("A"));
        assert.match((await b.replies()).classic,/A · Shared.*From A/s);
        await b.upload(first);assert.match(await b.preview.innerText(),/Add 0 /);await b.confirm();
      }
      const old={...first,notes:first.notes.map(({panelId,...n})=>n)};
      for(const [order,backup] of [["CBADE",old],["CDE",first],["ACAA",first]]){
        const name="uncertain-"+order+".html";
        source(name,"a","One",order,true);
        await b.open(name);await b.upload(backup);
        assert.match(await b.preview.innerText(),/matching panel ID/);
        await b.confirm();await b.open(name);
        assert.equal(await b.p.locator(".ovAside .ovNote").count(),0);
        assert.match(await b.p.locator(".ovUnmatched").innerText(),/From A/);
        const {normal,classic}=await b.replies();
        assert.match(normal,/Unmatched notes.*From A/s);
        assert.doesNotMatch(classic,/From A/);
        await b.click("Attach");await b.p.selectOption("#editor select","0");
        await b.click("Attach","#editor");await b.p.locator("#editor").waitFor({state:"hidden"});
        const attached=await b.download();
        assert.equal(attached.notes[0].panelId,"C");
        for(const copy of [backup,attached]){
          await b.upload(copy);assert.match(await b.preview.innerText(),/Add 0 /);await b.confirm();
          assert.deepEqual(await b.list(),["From A"]);
          assert.match((await b.replies()).classic,/C · Shared.*From A/s);
        }
      }
    });
    await run("native quote reattachment",async()=>{
      source("marks.html");
      await a.open("marks.html");
      await a.click("Annotate");
      await a.p.locator(".ovMark").first().click();
      await a.p.selectOption("#editor select","keep");
      await a.input("Remember");await a.save();
      const v1=await a.download();
      source("changed.html","a","Two");
      await b.open("changed.html");
      await b.upload(v1);await b.confirm();
      const replies=await b.replies();
      assert.match(replies.normal,/Unmatched notes.*One A.*Remember/s);
      assert.doesNotMatch(replies.classic,/Remember|One A/);
      await b.click("Attach");await b.p.selectOption("#editor select","1");await b.click("Attach","#editor");
      await b.p.locator("#editor").waitFor({state:"hidden"});
      await b.open("changed.html");
      assert.match(await b.p.locator(".ovInline").innerText(),/Remember/);
      const v2=await b.download();
      assert.equal(v2.notes.length,1);
      assert.equal(v2.notes[0].id,v1.notes[0].id);
      assert.equal(v2.notes[0].quote,"Two B");
      for(const backup of [v1,v2]){
        await b.upload(backup);assert.match(await b.preview.innerText(),/Add 0 /);await b.confirm();
        assert.deepEqual(await b.list(),["Remember"]);
        assert.match((await b.replies()).classic,/Two B.*Remember/s);
      }
      source("reverse-id.html","a","Two","EDCBA");await b.open("reverse-id.html");
      for(const backup of [v1,v2,v1]){
        await b.upload(backup);assert.doesNotMatch(await b.preview.innerText(),/conflict/i);await b.confirm();
        assert.deepEqual(await b.list(),["Remember"]);
      }
      assert.match((await b.replies()).classic,/Two B.*Remember/s);
      const old={...v1,notes:v1.notes.map(({id,...n})=>n)};
      source("remap.html","a","Two");await b.open("remap.html");
      await b.upload(old);await b.confirm();
      await b.click("Attach");await b.p.selectOption("#editor select","1");await b.click("Attach","#editor");
      await b.p.locator("#editor").waitFor({state:"hidden"});
      const remapped=await b.download();
      for(const backup of [old,remapped]){
        await b.upload(backup);assert.match(await b.preview.innerText(),/Add 0 /);await b.confirm();
        assert.deepEqual(await b.list(),["Remember"]);
        assert.equal((await b.download()).notes[0].quote,"Two B");
      }
      source("reverse.html","a","Two");await b.open("reverse.html");
      for(const backup of [old,remapped,old]){
        await b.upload(backup);await b.confirm();
        assert.deepEqual(await b.list(),["Remember"]);
      }
      assert.equal((await b.download()).notes[0].quote,"Two B");
    });
    const blockWrites=page=>page.evaluate(()=>{navigator.locks.request=()=>new Promise(()=>{})});
    await run("anonymous comment refilled after clearing and immediately reloaded",async()=>{
      const name="anonymous-refill.html";
      source(name,"a","One","CBADE");await a.open(name);
      await a.upload({format:"interview-atlas-legacy-notes-v1",comments:{A:"Legacy comment"},marks:[]});
      await a.confirm();
      assert.equal((await a.download()).notes[0].id,undefined);
      await a.edit("","Edit");
      await a.p.locator("#editor [role=status]").getByText(/Comment removed/).waitFor();
      // The empty value is durable. No lock for any of the next five writes
      // will be granted before the reload destroys this document.
      await blockWrites(a.p);
      await a.p.locator("#editor textarea").evaluate(field=>{
        for(let i=1;i<=5;i++){
          field.value="Refill "+i;
          field.dispatchEvent(new Event("input",{bubbles:true}));
        }
      });
      await a.p.reload();
      await a.p.locator('#rail [data-mode="overview"]').click();
      assert.match(await a.p.locator(".ovBody").nth(2).locator(".ovNote").innerText(),/Refill 5/);
      await b.open(name);
      const {notes,unmatched}=await b.download();
      assert.deepEqual(notes.map(n=>[n.panelId,n.note]),[["A","Refill 5"]]);
      assert.deepEqual(unmatched,[]);
    });
    await run("clearing original comments, undo and pending reload",async()=>{
      const name="clear.html";
      source(name);await a.open(name);
      await a.add("Remove by clearing");
      await a.edit("","Edit");
      await a.p.locator("#editor [role=status]").getByText(/Comment removed/).waitFor();
      await a.discard();await a.open(name);
      assert.deepEqual(await a.list(),["Remove by clearing"]);
      await a.edit("","Edit");await a.open(name);
      assert.deepEqual(await a.list(),[]);
      await a.add("Uncommitted removal");
      await blockWrites(a.p);
      await a.edit("","Edit");await a.open(name);
      assert.deepEqual(await a.list(),[]);
    });
    await run("pending comment after another tab edits or deletes it",async()=>{
      for(const remove of [false,true]){
        const name="delayed-"+remove+".html";
        await both(name);
        await a.add("Earlier");
        await b.open(name);
        await blockWrites(a.p);
        await a.edit("Pending","Edit");
        if(remove){
          await b.click("Delete");await b.click("Delete","#confirm");
          await b.p.locator(".ovNote").waitFor({state:"detached"});
        }else{
          await b.edit("From B","Edit");await b.save();
        }
        await a.open(name);
        assert.deepEqual(await a.list(),remove?[]:["From B"]);
        assert.match(await a.p.locator(".ovUnmatched").innerText(),/Pending/);
        await a.click("Discard draft");
        await a.open(name);
        assert.deepEqual(await a.list(),remove?[]:["From B"]);
        assert.equal(await a.p.locator(".ovUnmatched").count(),0);
      }
    });
    await run("partial autosave, source isolation and unrelated writes during reload",async()=>{
      const name="pending.html";
      await both(name);
      await a.edit("First");
      // Simulate an already committed prefix. The remaining input cannot
      // reach localStorage until after this document has been replaced.
      await a.p.locator("#editor [role=status]").getByText(/Saved automatically/).waitFor();
      await blockWrites(a.p);
      await a.input("First plus remaining text");
      await b.add("Independent");
      source(name,"b");
      await a.open(name);
      assert.deepEqual(await a.list(),[]);
      source(name);
      await a.open(name);
      assert.deepEqual(await a.list(),["First plus remaining text","Independent"]);
      await b.open(name);
      assert.deepEqual(await b.list(),["First plus remaining text","Independent"]);
    });
    await run("unavailable session storage still allows normal saves",async()=>{
      source("no-session.html");
      await a.open("no-session.html");
      await a.p.evaluate(()=>Object.defineProperty(window,"sessionStorage",{get(){throw new Error("Denied")}}));
      await a.add("Saved locally");
      await a.open("no-session.html");
      assert.deepEqual(await a.list(),["Saved locally"]);
    });
    for(const operation of ["getItem","setItem"])await run(operation+" failure during editing",async()=>{
      const name=operation+".html";
      await both(name);
      await a.add("Already saved");
      await b.open(name);
      // Only the first access fails. A later preference change or edit must
      // not treat the volatile copy as a replacement for the durable notes.
      await b.p.evaluate(method=>{
        const original=Storage.prototype[method];
        Storage.prototype[method]=function(...args){
          if(this!==localStorage)return original.apply(this,args);
          Storage.prototype[method]=original;
          throw new Error("Denied");
        };
      },operation);
      await b.add("Only in memory");
      await a.add("Concurrent");
      await b.click("Annotate");
      assert(await b.p.locator(".ovWarning").isVisible());
      assert.deepEqual(await b.list(),["Already saved","Only in memory"]);
      await a.open(name);
      assert.deepEqual(await a.list(),["Already saved","Concurrent"]);
    });
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
}
check().catch(error=>{console.error(error);process.exitCode=1});
