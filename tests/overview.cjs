// Synthetic browser coverage for the review board and both notes formats.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

async function check() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-notes-"));
  const file = name => path.join(work, name);
  const url = name => pathToFileURL(file(name)).href;
  fs.mkdirSync(file("in"));
  fs.writeFileSync(file("in/one.txt"), "[00:01–00:02] How did it work?\n[00:02–00:06] I measured throughput.");
  const build = name => execFileSync(process.env.PYTHON || "python",
    ["-m", "interview_atlas", "build", file("in"), "-o", file(name)], { encoding: "utf8" });
  build("out");
  const browser = await chromium.launch({
    executablePath: process.env.ATLAS_BROWSER || undefined, headless: true,
    args: ["--disable-background-networking", "--disable-sync", "--mute-audio"]
  });
  try {
    const page = await browser.newPage({ acceptDownloads: true });
    const errors = [];
    page.setDefaultTimeout(5000);
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => { if (/^https?:/.test(request.url())) errors.push(request.url()); });
    await page.route(/^https?:/, route => route.abort());
    const open = async name => {
      await page.goto(url(name));
      await page.locator('#rail [data-mode="overview"]').click();
    };
    const click = async (name, scope = ".ov") => {
      await page.locator(scope).getByRole("button", {name, exact: true}).first().click();
      if(scope==="#confirm"||scope==="#editor")await page.locator(".ov[aria-busy=true]").waitFor({state:"detached"});
    };
    const submit = () => click("Save", "#editor");
    const discard = async expected => {
      // The write lock can be asynchronous. Inspect storage at the exact
      // moment the editor closes, before the asynchronous close event.
      await page.locator("#editor").evaluate(editor=>{
        const close=editor.close;
        editor.close=function(){
          editor.close=close;
          const prefix="interview-atlas:notes:v2:"+location.pathname+":";
          const key=Object.keys(localStorage).find(k=>k.startsWith(prefix));
          window.notesAtDiscard=JSON.parse(localStorage.getItem(key)).notes.map(n=>n.note);
          close.call(editor);
        };
      });
      await click("Discard", "#confirm");
      await page.locator("#editor").waitFor({state:"hidden"});
      assert.deepEqual(await page.evaluate(()=>window.notesAtDiscard),expected);
    };
    const add = async text => {
      await click("Add comment");
      await page.fill("#editor textarea", text);
      await submit();
    };
    const upload = data => page.locator(".ov input[type=file]").setInputFiles({
      name: "notes.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data))
    });
    // File.text() is asynchronous. A closed dialog retains the last preview.
    const importPreview = page.locator("#confirm[open] .confirmText");
    const notes = page.locator(".ovNote");
    const exportNotes = async () => {
      const [download] = await Promise.all([page.waitForEvent("download"), click("Export notes JSON")]);
      return JSON.parse(fs.readFileSync(await download.path(), "utf8"));
    };
    const reloadBoard = async () => {
      await page.reload();
      await page.locator('#rail [data-mode="overview"]').click();
    };
    await open("out/index.html");
    assert.equal(await page.locator(".ovTabs button").count(), 5);
    assert(await page.locator(".ov .citation").count());
    await page.locator(".ov .citation").first().click();
    assert(await page.locator("#drawer").isVisible());
    assert(!await page.locator("#editor").isVisible());
    await page.keyboard.press("Escape");
    // Every input must be durable without requiring Save or appending duplicates.
    await click("Add comment");
    await page.fill("#editor textarea", "Auto");
    await page.locator("#editor textarea").pressSequentially(" saved");
    await reloadBoard();
    assert.match(await notes.innerText(), /Auto saved/);
    // Hold every remaining write in this document until reload destroys it.
    // Neither a timeout nor waiting after the final input can satisfy this.
    const blockWrites=()=>page.evaluate(()=>{navigator.locks.request=()=>new Promise(()=>{})});
    await click("Edit", ".ovNote");
    await blockWrites();
    await page.locator("#editor textarea").pressSequentially(" even with a delayed lock");
    await reloadBoard();
    assert.match(await notes.innerText(), /Auto saved even with a delayed lock/);
    await reloadBoard();
    assert.match(await notes.innerText(), /Auto saved even with a delayed lock/);
    await click("Edit", ".ovNote");
    await page.fill("#editor textarea", "Edited without Save");
    await reloadBoard();
    assert.match(await notes.innerText(), /Edited without Save/);
    await click("Edit", ".ovNote");
    await page.fill("#editor textarea", "Revert me");
    await click("Cancel", "#editor");
    await discard(["Edited without Save"]);
    await reloadBoard();
    assert.match(await notes.innerText(), /Edited without Save/);
    await click("Delete", ".ovNote");
    await click("Delete", "#confirm");
    await click("Add comment");
    await page.fill("#editor textarea", "Cancel new");
    await page.keyboard.press("Escape");
    await discard([]);
    await reloadBoard();
    assert.equal(await notes.count(), 0);
    await click("Add comment");
    await blockWrites();
    await page.fill("#editor textarea","Never reached local storage");
    await reloadBoard();
    assert.match(await notes.innerText(), /Never reached local storage/);
    await click("Delete", ".ovNote");
    await click("Delete", "#confirm");
    await reloadBoard();
    assert.equal(await notes.count(),0);
    const hostile = "Did it help? </textarea><img src=x onerror=alert(1)>";
    await add(hostile);
    await page.locator(".ovTabs button").nth(1).click();
    assert.equal(await notes.count(), 0);
    await page.locator(".ovMark").first().click();
    await page.selectOption("#editor select", "question");
    await page.fill("#editor textarea", "Clarify");
    await submit();
    await click("Edit", ".ovNote");
    await page.fill("#editor textarea", "Recheck");
    await submit();
    assert.match(await notes.innerText(), /Question.*Recheck/s);
    await page.getByLabel("Theme", {exact:true}).selectOption("blueprint");
    await page.getByLabel("Appearance", {exact:true}).selectOption("dark");
    await page.reload();
    await page.locator('#rail [data-mode="overview"]').click();
    assert.equal(await page.locator(".ov").getAttribute("data-theme"), "blueprint");
    assert.equal(await page.locator(".ov").getAttribute("data-scheme"), "dark");
    assert((await notes.innerText()).includes(hostile));
    assert.equal(await page.locator("img").count(), 0);
    await click("Review all notes · 2");
    const reply = await page.inputValue("#reader textarea");
    assert.match(reply, /Recheck/);
    assert.match(reply, /Did it help/);
    await page.keyboard.press("Escape");
    const data = await exportNotes();
    assert.equal(data.notes.length, 2);
    await click("Delete", ".ovNote");
    await click("Delete", "#confirm");
    assert.equal(await notes.count(), 0);
    await upload(data);
    await click("Import", "#confirm");
    assert.equal(await notes.count(), 1);
    await upload({...data, notes:[{kind:"__proto__"}]});
    await page.locator(".ovStatus").getByText("Invalid", {exact:false}).waitFor();
    assert.equal(await notes.count(), 1);
    fs.writeFileSync(file("in/two.txt"), "Q: Why?\nA: To check.");
    build("expanded");
    await open("expanded/index.html");
    assert.equal(await notes.count(), 0);
    await upload(data);
    await click("Import", "#confirm");
    assert.equal(await notes.count(), 1);

    const panels = Array.from("ABCDE", id => ({id, title:"Panel "+id, text:"Quote "+id, legacyKeys:["old-"+id]}));
    panels[1].legacyKeys = ["B|table|Removed", "B|p|Quote B"];
    panels[2].legacyKeys = ["C|p|Different passage"];
    panels[3].legacyKeys = panels[4].legacyKeys = ["ambiguous"];
    const fixture = (panels,source) => fs.readFileSync(file("out/index.html"), "utf8").replace(
      /(<script type="application\/json" id="atlas">)(.*?)(<\/script>)/s,
      (_, before, json, after) => before + JSON.stringify({...JSON.parse(json),
        legacy:{overview:{panels,source}}}).replace(/</g, "\\u003c") + after);
    const html = fixture(panels,"Saved source");
    fs.writeFileSync(file("original.html"), html);
    await open("original.html");
    assert.equal(await notes.count(), 0);
    await page.click("#translate");
    assert.equal(await page.locator(".ovBody:visible").count(), 5);
    assert.equal(await page.locator(".ovMode").getAttribute("aria-pressed"),"false");
    await click("Single panel");
    await click("Copy source");
    assert.equal(await page.inputValue("#reader textarea"), "Saved source");
    await page.keyboard.press("Escape");
    const legacy = {format:"interview-atlas-legacy-notes-v1", comments:{A:"Comment A"},
      marks:[{key:"B|p|Quote B",kind:"keep",note:"Legacy note"}]};
    await upload({...legacy,marks:[{key:"missing",kind:"__proto__",note:"Bad"}]});
    await page.locator(".ovStatus").getByText("Invalid", {exact:false}).waitFor();
    assert.equal(await notes.count(), 0);
    const mixed = {...legacy,comments:{...legacy.comments,Z:"Unknown panel"},
      marks:[...legacy.marks,...legacy.marks,{key:"missing",kind:"keep",note:"Orphan"},
        {key:"C|p|Different passage",kind:"question",note:"Moved"},
        {key:"B|table|Removed",kind:"concern",note:"Missing table"},
        {key:"ambiguous",kind:"concern",note:"Unclear"}]};
    await upload(mixed);
    assert.match(await importPreview.innerText(), /5 unmatched/);
    assert.match(await importPreview.innerText(), /no archive ID.*Panel A.*Comment A/);
    await click("Cancel","#confirm");
    assert.equal(await notes.count(), 0);
    await upload(mixed);
    await click("Import", "#confirm");
    const unmatched = page.locator(".ovUnmatched .ovNote");
    assert.equal(await unmatched.count(), 5);
    assert.match(await page.locator(".ovAside").innerText(), /Comment A/);
    const migrated = await exportNotes();
    assert.equal(migrated.notes.length, 2);
    assert.equal(migrated.unmatched.length, 5);
    await click("Review all notes · 7");
    assert.match(await page.inputValue("#reader textarea"), /Unknown panel.*Orphan.*Moved.*Unclear/s);
    await page.keyboard.press("Escape");
    await reloadBoard();
    await page.click("#translate");
    await click("Single panel");
    assert.equal(await unmatched.count(), 5);
    for(const payload of [mixed,migrated,legacy]){
      await upload(payload);
      await click("Import", "#confirm");
      assert.deepEqual(await exportNotes(), migrated);
    }
    await page.locator(".ovTabs button").nth(1).click();
    assert.match(await page.locator(".ovAside .ovNote").innerText(), /Quote B.*Legacy note/s);
    assert.match(await page.locator(".ovInline").innerText(), /Keep.*Legacy note/);
    await click("All panels");
    assert.equal(await page.locator(".ovBody:visible").count(), 5);
    assert.equal(await page.locator(".ovInline").count(), 1);
    const checkPrint = async () => {
      await page.emulateMedia({media:"print"});
      assert.deepEqual(await page.locator(".ovPrint h2:visible").allTextContents(), panels.map(p=>p.title));
      assert.equal(await page.locator(".ovPrint article:visible").count(), 5);
      assert.equal(await page.locator("button:visible,select:visible,textarea:visible,aside:visible,.ovNote:visible,.ovInline:visible").count(), 0);
      const printed = await page.locator("body").innerText();
      assert.doesNotMatch(printed,/Orphan|Legacy note|Comment A|Unknown panel|Unclear|Moved|Inline note/);
      for(const p of panels)assert(printed.includes(p.text));
      await page.emulateMedia({media:"screen"});
    };
    await checkPrint();
    await click("Single panel");
    assert.equal(await page.locator(".ovBody:visible").count(), 1);
    await checkPrint();
    await unmatched.filter({hasText:"Orphan"}).getByRole("button",{name:"Attach"}).click();
    await page.selectOption("#editor select","2");
    await click("Attach","#editor");
    assert.match(await page.locator(".ovInline").innerText(), /Orphan/);
    await upload(mixed);
    await click("Import","#confirm");
    assert.equal(await unmatched.count(),4);
    const relinked = await exportNotes();
    for(const text of ["Unknown panel","Moved","Unclear","Missing table"]){
      await unmatched.filter({has:page.getByText(text,{exact:true})}).getByRole("button",{name:"Attach"}).click();
      await page.selectOption("#editor select","3");
      await click("Attach","#editor");
    }
    assert.equal(await unmatched.count(),0);
    await page.locator(".ovTabs button").nth(1).click();
    assert.match(await notes.innerText(), /Quote B.*Legacy note/s);
    await click("All panels");
    const bodyE = page.locator(".ovBody").nth(4);
    const paragraph = bodyE.locator(".prose p");
    await click("Annotate");
    await paragraph.click({position:{x:10,y:10}});
    await page.fill("#editor textarea","Inline note");
    assert.equal(await page.inputValue("#editor select"), "");
    assert(await page.locator("#editor .action").isDisabled());
    await page.selectOption("#editor select","suggestion");
    await submit();
    assert.match(await bodyE.locator(".ovInline").innerText(),/Suggestion.*Inline note/);
    await paragraph.click({position:{x:10,y:10}});
    assert.equal(await page.inputValue("#editor textarea"),"Inline note");
    await checkPrint();
    await page.fill("#editor textarea","Inline edited");
    await submit();
    assert.match(await bodyE.locator(".ovInline").innerText(),/Inline edited/);
    assert.equal(await bodyE.locator(".ovNote").count(),1);
    await bodyE.getByRole("button",{name:"Add comment"}).click();
    await page.fill("#editor textarea", "Comment E");
    await submit();
    assert.match(await bodyE.locator(".ovAside").innerText(),/Comment E/);
    await page.locator(".ovTabs button").nth(1).click();
    await page.getByLabel("Source", {exact:true}).selectOption("current");
    assert.equal(await notes.count(), 0);
    await page.setViewportSize({width:360,height:740});
    await page.click("#translate");
    await click("添加评论");
    await page.fill("#editor textarea", "中文测试");
    await click("保存", "#editor");
    assert.match(await notes.innerText(), /中文测试/);
    assert(await page.evaluate(() => document.querySelector("#paper").scrollWidth <= 360));
    await click("全部面板");
    assert.equal(await page.locator(".ovBody:visible").count(),5);
    assert(await page.evaluate(() => document.querySelector("#paper").scrollWidth <= 360));
    await page.setViewportSize({width:1280,height:800});
    for(const [i, order] of [[mixed,relinked], [relinked,mixed]].entries()){
      const filename = "combine-"+i+".html";
      fs.writeFileSync(file(filename),html);
      await open(filename);
      await page.click("#translate");
      for(const item of order){
        await upload(item);
        await click("Import","#confirm");
      }
      assert.deepEqual(await exportNotes(),relinked);
      const alternate = {key:"missing",kind:"keep",note:"Alternate comment"};
      await upload({...legacy,marks:[alternate]});
      await click("Import","#confirm");
      await upload(relinked);
      await click("Import","#confirm");
      assert.deepEqual((await exportNotes()).unmatched,[...relinked.unmatched,alternate]);
    }
    // The original source stays intact. Only the sibling-of-index version
    // redirects relative documents to the preserved legacy tree.
    const raw = "[File](./notes/report.md#page)\n[Listen](面试检索与回听.html#t=1)\n[Here](#here)";
    const long = panels.map(p=>({...p}));
    long[2].text = Array.from({length:180},(_,i)=>"Line "+i).join("\n\n")+
      "\n\n- A list item\n\n| Name | Count |\n| --- | --- |\n| Test | 10 |";
    const sample = fixture(long,raw);
    fs.writeFileSync(file("long.html"),sample);
    await page.setViewportSize({width:1460,height:850});
    const openTest = async filename => {
      await open(filename);
      await page.click("#translate");
    };
    const downloadMarkdown = async () => {
      const [download] = await Promise.all([page.waitForEvent("download"), click("Download Markdown","#reader")]);
      return fs.readFileSync(await download.path(), "utf8");
    };
    await openTest("long.html");
    assert.equal(await page.locator(".ov").getAttribute("data-scheme"),"light");
    assert.match(await page.locator(".ov .prose").first().evaluate(e=>getComputedStyle(e).fontFamily),/Palatino/);
    await page.setViewportSize({width:1024,height:780});
    assert.equal(await page.locator(".ovBody").evaluateAll(items=>new Set(items.map(e=>e.offsetLeft)).size),2);
    assert(await page.locator("#paper").evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    await page.setViewportSize({width:1460,height:850});
    await page.emulateMedia({colorScheme:"dark"});
    for(const theme of ["blueprint","shadcn","paper"]){
      await page.getByLabel("Theme",{exact:true}).selectOption(theme);
      for(const scheme of ["auto","dark","light"]){
        await page.getByLabel("Appearance",{exact:true}).selectOption(scheme);
        assert.equal(await page.locator(".ov").getAttribute("data-theme"),theme);
        assert.equal(await page.locator(".ov").evaluate(e=>getComputedStyle(e).colorScheme),scheme==="light"?"light":"dark");
      }
    }
    await page.emulateMedia({colorScheme:"light"});
    await click("Copy source");
    assert.equal(await downloadMarkdown(),raw);
    await page.selectOption("#reader select","alternate");
    assert.equal(await downloadMarkdown(),raw.replace("./notes/","legacy-original/notes/"));
    await page.keyboard.press("Escape");
    assert.equal(await page.locator(".ovMode").getAttribute("aria-pressed"),"false");
    await click("Annotate");
    await click("Annotate");
    await reloadBoard();
    await page.click("#translate");
    assert.equal(await page.locator(".ovMode").getAttribute("aria-pressed"),"false");
    assert.equal(await page.locator(".ovMark:visible").count(),0);
    await page.locator(".ov .prose p").first().click();
    assert(!await page.locator("#editor").isVisible());
    await click("Annotate");
    await page.locator(".ovTabs button").nth(2).click();
    assert(await page.locator(".ovBody").evaluate(e=>e.scrollHeight<=e.clientHeight+1));
    await click("All panels");
    const third = page.locator(".ovBody").nth(2);
    const listMark = third.locator("li .ovMark");
    const atAnchor = () => listMark.evaluate(e=>({
      y:e.getBoundingClientRect().top,
      scroll:document.querySelector("#paper").scrollTop,
      sticky:Math.abs(document.querySelector(".ovBar").getBoundingClientRect().top-
        document.querySelector("#paper").getBoundingClientRect().top)<1
    }));
    const checkLayout = async () => {
      assert(await page.locator(".ovBody,.ovAside").evaluateAll(items=>items.every(e=>e.scrollHeight<=e.clientHeight+1)));
      assert(await page.locator("#paper").evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    };
    await checkLayout();
    for(const width of [320,390,760]){
      await page.setViewportSize({width,height:720});
      await checkLayout();
      assert.equal(await page.locator(".ovBody").evaluateAll(items=>new Set(items.map(e=>e.offsetLeft)).size),1);
    }
    await page.setViewportSize({width:1460,height:850});
    assert(await third.evaluate(e=>e.offsetWidth===e.parentElement.clientWidth));
    for(let i=0;i<2;i++){
      await listMark.evaluate(e=>e.scrollIntoView({block:"center"}));
      const before=await atAnchor();
      assert(before.scroll>3000 && before.sticky);
      await listMark.click();
      assert(await page.locator("#editor .action").isDisabled());
      await page.selectOption("#editor select","suggestion");
      await submit();
      const after=await atAnchor();
      assert(Math.abs(after.y-before.y)<=1 && after.sticky);
      assert(await listMark.evaluate(e=>document.activeElement===e));
    }
    await third.getByRole("button",{name:"Add comment"}).click();
    await page.fill("#editor textarea","First\nSecond");
    await submit();
    const duplicates = await exportNotes();
    assert.equal(duplicates.notes.length,3);
    assert.equal(new Set(duplicates.notes.map(n=>n.id)).size,3);
    assert.equal(await third.locator("li .ovInline button").count(),2);
    assert.equal(await third.locator(".ovNote").count(),3);
    const oldNative={...duplicates,notes:duplicates.notes.map(({id,...fields})=>fields)};
    delete oldNative.marking;
    for(const [i,order] of [[duplicates,oldNative],[oldNative,duplicates]].entries()){
      const name="twins-"+i+".html";
      fs.writeFileSync(file(name),sample);
      await openTest(name);
      // Force the previous dialog to remain in the DOM during the next read.
      await page.evaluate(() => {
        const read = File.prototype.text;
        File.prototype.text = async function() {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return read.call(this);
        };
      });
      for(const [j,payload] of [...order,...order].entries()){
        await upload(payload);
        assert.match(await importPreview.innerText(),j===0?/Add 3 /:/Add 0 /);
        await click("Import","#confirm");
        assert.deepEqual((await exportNotes()).notes.map(({id,...fields})=>fields),oldNative.notes);
        if(i===0)assert.deepEqual((await exportNotes()).notes,duplicates.notes);
      }
      await upload({...duplicates,archiveIds:"unrelated"});
      await page.locator(".ovStatus").getByText("Invalid",{exact:false}).waitFor();
      assert.equal((await exportNotes()).notes.length,3);
    }
    assert.equal(await page.locator(".ovBody:visible").count(),5);
    await third.locator(".tableScroll").click();
    await page.selectOption("#editor select","concern");
    await page.fill("#editor textarea","Check this\nCheck that");
    await submit();
    await click("Review all notes · 4");
    await page.selectOption("#reader select","alternate");
    const classic = await page.inputValue("#reader textarea");
    assert.match(classic,/## Comments\n- \*\*C · Panel C\*\*\n  > First\n  > Second\n\n## Annotations/);
    assert.match(classic,/\*\*C · Concern\*\*.*\n  > Check this\n  > Check that/);
    assert.equal(await downloadMarkdown(),classic);
    await page.keyboard.press("Escape");
    await page.emulateMedia({media:"print"});
    const printed = await page.locator(".ovBar").getByText("Print with annotations",{exact:true}).evaluate(button=>{
      let during;
      const print=window.print;
      window.print=()=>{during=document.body.innerText};
      try{button.click()}finally{window.print=print}
      return {during,after:document.body.innerText};
    });
    assert.equal((printed.during.match(/Suggestion/g)||[]).length,2);
    assert.match(printed.during,/Concern.*Check this\s+Check that/);
    assert.doesNotMatch(printed.during,/First|Second/);
    assert.doesNotMatch(printed.after,/Suggestion|Check this|First|Second/);
    await page.emulateMedia({media:"screen"});
    await click("Annotate");
    const inline=third.locator(".ovInline button").first();
    await inline.evaluate(b=>b.click());
    assert(!await page.locator("#editor").isVisible());
    await click("Annotate");
    await inline.click();
    assert(await page.locator("#editor").isVisible());
    await click("Cancel","#editor");
    const earlier="A".repeat(59)+" B more text";
    const ordered=panels.map((p,i)=>i?p:{...p,text:earlier+"\n\nMiddle\n\nLast"});
    fs.writeFileSync(file("ordered.html"),fixture(ordered,raw));
    await openTest("ordered.html");
    await click("Annotate");
    for(const i of [2,1,0]){
      await page.locator(".ovBody").first().locator(".ovMark").nth(i).click();
      await page.selectOption("#editor select","keep");
      await submit();
    }
    await click("Review all notes · 3");
    assert((await page.inputValue("#reader textarea")).includes(earlier));
    await page.selectOption("#reader select","alternate");
    assert.match(await page.inputValue("#reader textarea"),/"A{59}…".*"Middle".*"Last"/s);
    await page.keyboard.press("Escape");
    await page.addInitScript(() => Object.defineProperty(window,"localStorage",{get(){throw new Error("denied")}}));
    await open("out/index.html");
    await add("Volatile");
    assert(await page.locator(".ovWarning").isVisible());
    assert.match(await notes.innerText(), /Volatile/);
    assert.equal((await exportNotes()).notes[0].note,"Volatile");
    assert.deepEqual(errors, []);
    console.log("Review panels, browser storage, note migration, isolation, offline and mobile checks passed.");
  } finally {
    await browser.close();
  }
}
check().catch(error => {console.error(error);process.exitCode=1});
