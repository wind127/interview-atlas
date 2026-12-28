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
    const add = async text => {
      await click("Add comment");
      await page.fill("#editor textarea", text);
      await submit();
    };
    const upload = data => page.locator(".ov input[type=file]").setInputFiles({
      name: "notes.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data))
    });
    const notes = page.locator(".ovNote");
    await open("out/index.html");
    assert.equal(await page.locator(".ovTabs button").count(), 5);
    assert(await page.locator(".ov .citation").count());
    await page.locator(".ov .citation").first().click();
    assert(await page.locator("#drawer").isVisible());
    await page.keyboard.press("Escape");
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
    const [download] = await Promise.all([page.waitForEvent("download"), click("Export notes JSON")]);
    const data = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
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
      marks:[{key:"old-B",kind:"keep",note:"Legacy note"}]};
    await upload({...legacy,marks:[{key:"missing",kind:"keep",note:"Bad"}]});
    await page.locator(".ovStatus").getByText("Invalid", {exact:false}).waitFor();
    assert.equal(await notes.count(), 0);
    await upload(legacy);
    await click("Import", "#confirm");
    await page.locator(".ovTabs button").nth(1).click();
    assert.match(await notes.innerText(), /Quote B.*Legacy note/s);
    await page.getByLabel("Source", {exact:true}).selectOption("current");
    assert.equal(await notes.count(), 0);
    await page.setViewportSize({width:360,height:740});
    await page.click("#translate");
    await click("添加评论");
    await page.fill("#editor textarea", "中文测试");
    await click("保存", "#editor");
    assert.match(await notes.innerText(), /中文测试/);
    assert(await page.evaluate(() => document.querySelector("#paper").scrollWidth <= 360));
    await page.setViewportSize({width:1280,height:800});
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
