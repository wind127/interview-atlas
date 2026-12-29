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
    const useEnglish = async () => {
      if (await page.locator("html").getAttribute("lang") === "zh-CN") await page.click("#translate");
      assert.equal(await page.locator("html").getAttribute("lang"), "en");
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
    const fixture = (panels,source,settings={}) => fs.readFileSync(file("out/index.html"), "utf8").replace(
      /(<script type="application\/json" id="atlas">)(.*?)(<\/script>)/s,
      (_, before, json, after) => before + JSON.stringify({...JSON.parse(json),
        legacy:{overview:{panels,source,...settings}}}).replace(/</g, "\\u003c") + after);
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
    await page.selectOption("#reader select","alternate");
    assert.doesNotMatch(await page.inputValue("#reader textarea"), /Unknown panel|Orphan|Moved|Unclear/);
    await page.keyboard.press("Escape");
    await reloadBoard();
    assert.equal(await page.locator("html").getAttribute("lang"), "en");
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
      await useEnglish();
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
      await useEnglish();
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
    assert.equal(await page.locator("html").getAttribute("lang"), "en");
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
    // Original-browser keys are built from DOM text, before any Markdown
    // conversion. Exercise the actual Python parser and both JSON formats.
    const fruit="P".repeat(79)+"🍐";
    const originalBlocks=[
      ["A","p","Garden open"],["A","li","One"],["A","li","Two"],
      ["B","p","Check"],["B","li","Repeat"],["B","li","Repeat"],["B","li","Finish"],
      ["C","table","Soil Clay","<tr><th>Soil</th><th>Clay</th></tr>"],["C","p","Table end"],
      ["D","p",fruit],["D","p","inlinebreaks","inline<br>breaks"],["D","h3","Subtitle"],
      ["D","blockquote","Block"],["D","pre","Code example","Code\n  example"],
      ["E","p","Home"],["E","p","Count"],["E","p","End"],["E","p","1. Ordinary"],["E","p","Literal **text**"]
    ];
    const parseOriginal = (name,bodies)=>{
      const source=Object.entries(bodies).map(([id,body])=>
        '<section class="am-panel" id="panel-'+id+'"><h2>Panel '+id+'</h2>'+body+'</section>').join("");
      const doc='<html data-theme="shadcn" data-mode="auto">'+source+'</html>';
      const parsed=JSON.parse(execFileSync(process.env.PYTHON || "python",["-B","-X","utf8","-c",[
        "from interview_atlas.legacy_pages import BoardParser","import json, sys",
        "p=BoardParser(lambda label, href: label)","p.feed(sys.stdin.read())","print(json.dumps(p.board()))"
      ].join("\n")],{encoding:"utf8",input:doc}));
      fs.writeFileSync(file(name),fixture(parsed.panels,parsed.source,parsed));
    };
    const original = (name,order,replace=false)=>parseOriginal(name,Object.fromEntries(Array.from(order,id=>{
      const body=originalBlocks.filter(([panel])=>panel===id).map(([,tag,text,html])=>
        "<"+tag+">"+(html??text)+"</"+tag+">").join("");
      return [id,replace?body.replace("Garden open","Garden closed"):body];
    })));
    const occurrences=new Map();
    const browserBackup={format:legacy.format,comments:{A:"Comment on A"},marks:originalBlocks.map(([panel,tag,text],i)=>{
      const base=panel+"|"+tag+"|"+text.slice(0,80),n=occurrences.get(base)??0;
      occurrences.set(base,n+1);
      return {key:base+(n?"\t"+n:""),kind:"keep",note:"Entry "+i+"."};
    })};
    original("template.html","ABCDE");
    await openTest("template.html");
    await upload(browserBackup);await click("Import","#confirm");
    const templateBackup=await exportNotes();
    assert.equal(templateBackup.notes.length,20);
    assert.deepEqual(templateBackup.unmatched,[]);
    assert.deepEqual(templateBackup.notes.slice(1).map(n=>n.legacyKey),browserBackup.marks.map(n=>n.key));
    const recovered=[9,10,11,12,13,17,18].map(i=>browserBackup.marks[i]);
    const quarantined={...templateBackup,notes:[],unmatched:recovered};
    await upload(quarantined);assert.match(await importPreview.innerText(),/Add 0 /);await click("Import","#confirm");
    assert.deepEqual(await exportNotes(),templateBackup);
    const theme=page.getByLabel("Theme",{exact:true});
    const appearance=page.getByLabel("Appearance",{exact:true});
    await theme.selectOption("blueprint");await appearance.selectOption("dark");
    await openTest("template.html");
    assert.equal(await theme.inputValue(),"shadcn");
    assert.equal(await appearance.inputValue(),"auto");
    assert.equal(await page.locator(".ovInline button").count(),19);
    for(const [i,[panel,tag]] of originalBlocks.entries()){
      const note=page.locator(".ovBody").nth("ABCDE".indexOf(panel)).locator(".ovInline button").filter({hasText:"Entry "+i+"."});
      assert.equal(await note.count(),1);
      if(tag!=="table")assert.equal(await note.evaluate(n=>n.closest("[data-ov-block]").localName),tag);
    }
    assert(await page.locator(".ovReading").getByText("Literal **text**",{exact:false}).count());
    await click("Review all notes · 20");
    await page.selectOption("#reader select","alternate");
    assert.match(await page.inputValue("#reader textarea"),/"Soil Clay".*Lines starting with ">"/s);
    await page.keyboard.press("Escape");
    await page.emulateMedia({media:"print"});
    assert.equal(await page.locator(".ovPrintMarks>span:visible").count(),19);
    assert.doesNotMatch(await page.locator("body").innerText(),/Comment on A|Copy code/);
    await page.emulateMedia({media:"screen"});
    await page.getByLabel("Default print",{exact:true}).selectOption("clean");
    await page.getByLabel("On reopen",{exact:true}).selectOption("remember");
    await theme.selectOption("paper");await appearance.selectOption("dark");
    await openTest("template.html");
    assert.equal(await theme.inputValue(),"paper");assert.equal(await appearance.inputValue(),"dark");
    assert.equal(await page.locator(".ovPrintMarks").count(),0);
    original("modified.html","CBADE",true);
    await openTest("modified.html");await upload(templateBackup);
    assert.match(await importPreview.innerText(),/1 marks no longer match/);
    await click("Import","#confirm");
    assert.equal(await page.locator(".ovInline button").count(),18);
    await click("Review all notes · 20");
    const split=(await page.inputValue("#reader textarea")).split("## Unmatched notes");
    assert.doesNotMatch(split[0],/Garden open/);assert.match(split[1],/Garden open.*Entry 0\./s);
    await page.selectOption("#reader select","alternate");
    const current=await page.inputValue("#reader textarea");
    assert.match(current,/A · Panel A.*Comment on A/s);
    assert.doesNotMatch(current,/Garden open|Entry 0\./);
    await page.keyboard.press("Escape");
    await click("Attach");
    const destination=await page.locator("#editor option").filter({hasText:"Garden closed"}).getAttribute("value");
    await page.selectOption("#editor select",destination);await click("Attach","#editor");
    for(const copy of [browserBackup,templateBackup,await exportNotes()]){
      await upload(copy);assert.match(await importPreview.innerText(),/Add 0 /);await click("Import","#confirm");
      assert.equal(await page.locator(".ovInline button").count(),19);
      assert.equal((await exportNotes()).notes.length,20);
    }
    await click("Review all notes · 20");
    await page.selectOption("#reader select","alternate");
    assert.match(await page.inputValue("#reader textarea"),/Garden closed.*Entry 0\./s);
    await page.keyboard.press("Escape");
    original("recovered.html","ABCDE");
    await openTest("recovered.html");await upload(quarantined);await click("Import","#confirm");
    assert.equal(await page.locator(".ovInline button").count(),7);
    assert.equal(await page.locator(".ovUnmatched").count(),0);
    await upload(browserBackup);await click("Import","#confirm");
    assert.equal((await exportNotes()).notes.length,20);
    // Equal text in a paragraph and a list item has opposite document
    // occurrence indices after reordering. Both marks must follow their tag.
    const sameP="<p>Shared</p>",sameLi="<ul><li>Shared</li></ul>";
    const byTag=async()=>page.locator(".ovReading .ovInline button").evaluateAll(buttons=>
      buttons.map(b=>[b.closest("[data-ov-block]").localName,b.textContent]));
    const originals={format:legacy.format,comments:{},marks:["p","li"].map(tag=>
      ({key:"A|"+tag+"|Shared",kind:"keep",note:"Imported "+tag}))};
    parseOriginal("equal.html",{A:sameP+sameLi});await openTest("equal.html");
    await upload(originals);await click("Import","#confirm");
    const withTags=await exportNotes();
    assert.deepEqual(withTags.notes.map(n=>[n.blockTag,n.tagIndex]),[["p",0],["li",0]]);
    const noTags={...withTags,notes:withTags.notes.map(({blockTag,tagIndex,...n})=>n)};
    for(const [i,first] of [originals,noTags,withTags].entries()){
      const name="reversed-"+i+".html";
      parseOriginal(name,{A:sameLi+sameP});await openTest(name);
      for(const [j,pack] of [first,originals,withTags,noTags].entries()){
        await upload(pack);
        assert.match(await importPreview.innerText(),j===0?/Add 2 /:/Add 0 /);
        await click("Import","#confirm");
        assert.deepEqual(await byTag(),[["li","Keep · Imported li"],["p","Keep · Imported p"]]);
      }
      await openTest(name);
      assert.equal((await exportNotes()).notes.length,2);
    }
    parseOriginal("native-equal.html",{A:sameP+sameLi});await openTest("native-equal.html");
    await click("Annotate");
    for(const tag of ["p","li"]){
      await page.locator(".ovReading "+tag+" .ovMark").click();
      await page.selectOption("#editor select","question");
      await page.fill("#editor textarea","Native "+tag);await submit();
    }
    const direct=await exportNotes();
    assert.deepEqual(direct.notes.map(n=>[n.blockTag,n.tagIndex]),[["p",0],["li",0]]);
    parseOriginal("native-reversed.html",{A:sameLi+sameP});await openTest("native-reversed.html");
    for(let i=0;i<2;i++){
      await upload(direct);assert.match(await importPreview.innerText(),i===0?/Add 2 /:/Add 0 /);
      await click("Import","#confirm");
      assert.deepEqual(await byTag(),[["li","Question · Native li"],["p","Question · Native p"]]);
    }
    // The old reader indexed parent blocks first, including both headings
    // inside a panel. It also allowed separate marks on each nested child.
    const prefix="W".repeat(80);
    parseOriginal("nested.html",{
      A:"<p>Open</p><ol><li>First</li><li>Next</li></ol><h2>Subsection</h2><p>Before</p>"+
        "<blockquote><p>Quote 1</p><p>Quote 2</p></blockquote><h1>Head inside</h1>"+
        "<ul><li>Outer<ul><li>Inner</li></ul></li></ul>",
      B:"<p>Check</p><ul><li>Repeat</li><li>Repeat</li><li>Finish</li></ul>",
      C:"<table><tr><th>Soil</th><th>Clay</th></tr></table><p>Table end</p>",
      D:"<p>"+prefix+"X</p><p>"+prefix+"Y</p>",
      E:"<p>Home</p><p>Count</p><p>End</p>"
    });
    const keys=["A|p|Open","A|li|First","A|li|Next","A|h2|Subsection","A|p|Before",
      "A|blockquote|Quote 1 Quote 2","A|p|Quote 1","A|p|Quote 2","A|h1|Head inside","A|li|Outer Inner",
      "A|li|Inner","B|p|Check","B|li|Repeat","B|li|Repeat\t1","B|li|Finish","C|table|Soil Clay",
      "C|p|Table end","D|p|"+prefix,"D|p|"+prefix+"\t1","E|p|Home","E|p|Count","E|p|End"];
    const nested={format:legacy.format,comments:{A:"Panel comment"},marks:keys.map((key,i)=>
      ({key,kind:["suggestion","keep","question","concern"][i%4],note:i===5?"":"Nested "+i+"."}))};
    await openTest("nested.html");await upload(nested);await click("Import","#confirm");
    await openTest("nested.html");
    const tree=await exportNotes();
    assert.deepEqual(tree.unmatched,[]);
    assert.deepEqual(tree.notes.slice(1).map(n=>n.legacyKey),keys);
    assert.equal(await page.locator(".ovReading .ovInline button").count(),22);
    assert.equal(await page.locator(".ovReading>.ovHead h2").first().innerText(),"Panel A");
    assert.match(await page.locator(".ovReading article h2>.ovInline").innerText(),/Nested 3\./);
    assert.match(await page.locator(".ovReading article h1>.ovInline").innerText(),/Nested 8\./);
    assert.equal(await page.locator(".ovReading blockquote>.ovInline").innerText(),"Keep");
    assert.match(await page.locator(".ovReading li:has(li)>.ovInline").innerText(),/Nested 9\./);
    await click("Annotate");
    for(const [selector,quote,note] of [["blockquote p","Quote 1","Nested 6."],["li li","Inner","Nested 10."]]){
      await page.locator(".ovReading "+selector).first().evaluate(node=>node.click());
      assert.equal(await page.locator("#editor .modalHint").innerText(),quote);
      assert.equal(await page.inputValue("#editor textarea"),note);
      assert.equal(await page.inputValue("#editor select"),"question");
      await page.keyboard.press("Escape");
    }
    await click("Review all notes · 23");await page.selectOption("#reader select","alternate");
    assert.match(await page.inputValue("#reader textarea"),/A · Panel A.*"Subsection".*"Quote 1 Quote 2".*"Quote 1".*"Quote 2".*"Head inside".*"Outer Inner".*"Inner"/s);
    await page.keyboard.press("Escape");
    for(const pack of [nested,tree]){
      await upload(pack);assert.match(await importPreview.innerText(),/Add 0 /);await click("Import","#confirm");
    }
    assert.equal((await exportNotes()).notes.length,23);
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
