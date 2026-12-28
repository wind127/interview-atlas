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
    const click = (name, scope = ".ov") => page.locator(scope).getByRole("button", {name, exact: true}).first().click();
    const submit = () => click("Save", "#editor");
    const discard = async expected => {
      // Inspect the same click, before the asynchronous dialog close event.
      // The next user action may be a reload or another edit.
      await page.locator("#confirm .danger").evaluate(button=>{
        button.addEventListener("click",()=>{
          const prefix="interview-atlas:notes:v1:"+location.pathname+":";
          const key=Object.keys(localStorage).find(k=>k.startsWith(prefix));
          window.notesAtDiscard=JSON.parse(localStorage.getItem(key)).notes.map(n=>n.note);
        },{once:true});
      });
      await click("Discard", "#confirm");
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
    const html = fs.readFileSync(file("out/index.html"), "utf8").replace(
      /(<script type="application\/json" id="atlas">)(.*?)(<\/script>)/s,
      (_, before, json, after) => before + JSON.stringify({...JSON.parse(json),
        legacy:{overview:{panels,source:"Saved source"}}}).replace(/</g, "\\u003c") + after);
    fs.writeFileSync(file("original.html"), html);
    await open("original.html");
    assert.equal(await notes.count(), 0);
    await page.click("#translate");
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
    assert.match(await page.locator("#confirm .confirmText").innerText(), /5 unmatched/);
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
    await paragraph.click({position:{x:10,y:10}});
    await page.fill("#editor textarea","Inline note");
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
    await page.addInitScript(() => Object.defineProperty(window,"localStorage",{get(){throw new Error("denied")}}));
    await open("out/index.html");
    await add("Volatile");
    assert(await page.locator(".ovWarning").isVisible());
    assert.match(await notes.innerText(), /Volatile/);
    assert.deepEqual(errors, []);
    console.log("Review panels, browser storage, note migration, isolation, offline and mobile checks passed.");
  } finally {
    await browser.close();
  }
}
check().catch(error => {console.error(error);process.exitCode=1});
