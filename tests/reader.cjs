// Offline search and playback regression test. No recordings or model downloads.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const work = fs.mkdtempSync(path.join(process.env.ATLAS_READER_WORK || os.tmpdir(), "atlas-reader-"));
const input = path.join(work, "input"), output = path.join(work, "output");
fs.mkdirSync(input);
for (const name of ["Atlas", "Beacon"]) {
  fs.writeFileSync(path.join(input, name + ".txt"), "Q: What changed?\nA: Only one thing.");
}
execFileSync(process.env.PYTHON || "python", ["-m", "interview_atlas", "build", input, "-o", output, "--offline"]);
const file = path.join(output, "index.html"), html = fs.readFileSync(file, "utf8");
const original = html.match(/<script type="application\/json" id="atlas">([\s\S]*?)<\/script>/)[1];
const payload = JSON.parse(original);
// Add imported metadata and timed cues independent of extraction heuristics.
const categories = ["fundamentals", "projects", "coding", "scenarios", "behavioral"];
const aliases = ["八股知识", "项目深挖", "算法手撕", "场景设计", "HR面试"];
const audio = Buffer.alloc(44 + 8000 * 60, 128);
audio.write("RIFF"); audio.writeUInt32LE(audio.length - 8, 4); audio.write("WAVEfmt ", 8);
audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
audio.writeUInt32LE(8000, 24); audio.writeUInt32LE(8000, 28);
audio.writeUInt16LE(1, 32); audio.writeUInt16LE(8, 34);
audio.write("data", 36); audio.writeUInt32LE(audio.length - 44, 40);
fs.mkdirSync(path.join(output, "02-audio"), { recursive: true });
for (const [index, session] of payload.sessions.entries()) {
  session.name = index ? "Beacon" : "Atlas";
  session.duration = 60;
  session.audio = "02-audio/" + index + ".wav";
  fs.writeFileSync(path.join(output, session.audio), audio);
  session.cards = categories.map((category, n) => ({
    q: "Shared question " + n, a: "A" + n, topic: "Latency", t: n + 2,
    tag: index ? "Z" : n < 2 ? "Cache lite" : "Cache", category, mastery: "practice"
  }));
  session.segments = Array.from({ length: 50 }, (_, n) => ({
    start: n, end: n + 1, text: "Only line " + n + (n >= 2 && n < 7 ? " Shared question " + (n - 2) : "")
  }));
}
fs.writeFileSync(file, html.replace(original, () => JSON.stringify(payload)));

async function check() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.ATLAS_BROWSER || undefined,
    args: ["--disable-background-networking", "--disable-sync", "--mute-audio"] });
  try {
    const page = await browser.newPage({ offline: true });
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", req => { if (!req.url().startsWith("file:")) errors.push(req.url()); });
    await page.route(/^https?:/, route => route.abort());
    const button = name => page.getByRole("button", { name, exact: true }).first();
    const filter = name => page.getByRole("combobox", { name, exact: true });
    const query = async value => { await page.fill("#search", value); await page.press("#search", "Enter"); };
    const goto = mode => page.click('#rail [data-mode="' + mode + '"]');
    const speed = () => page.locator("audio").evaluate(a => a.playbackRate);
    const clock = () => page.locator("audio").evaluate(a => a.currentTime);
    const current = () => page.locator("#lines [aria-current]").innerText();
    await page.goto(pathToFileURL(file).href);
    await page.fill(".quickSearch input", "Atlas Shared");
    // Live search can already have transferred focus to the bank input.
    await page.keyboard.press("Enter");
    assert.equal(await button("Cards · 5").getAttribute("aria-pressed"), "true");
    await button("Transcript lines · 5").click();
    assert.equal(await page.locator("#content .segment").count(), 5);
    await button("Cards · 5").click();
    for (const [i, alias] of aliases.entries()) {
      await query("Atlas " + alias);
      assert.equal(await page.locator(".question").innerText(), "Shared question " + i);
    }
    await query("Atlas Shared");
    await filter("Session scope").selectOption(payload.sessions[0].id);
    assert.deepEqual(await filter("Tag").locator("option").allTextContents(), ["All tags", "Cache · 3", "Cache lite · 2"]);
    await filter("Tag").selectOption("Cache");
    await filter("Topics").selectOption("Latency");
    await filter("Self-rating").selectOption("practice");
    assert.equal(await page.locator("#choices .choice").count(), 3);
    await page.locator("#choices .choice").nth(1).click();
    await button("Practice question").click();
    await button("Next").click();
    await button("Back to question bank").click();
    assert.equal(await page.locator(".question").innerText(), "Shared question 3");
    assert.equal(await filter("Tag").inputValue(), "Cache");
    assert.equal(await filter("Session scope").inputValue(), payload.sessions[0].id);
    assert.equal(await filter("Topics").inputValue(), "Latency");
    assert.equal(await filter("Self-rating").inputValue(), "practice");
    assert.equal(await page.inputValue("#search"), "Atlas Shared");
    await query("Atlas Only");
    assert.equal(await button("Transcript lines · 50").getAttribute("aria-pressed"), "true");
    await button("Next page").click();
    assert.equal(await page.locator("#content .segment").count(), 10);
    await page.locator("#hit-47").scrollIntoViewIfNeeded();
    const pos = await page.locator("#paper").evaluate(node => node.scrollTop);
    await page.click("#hit-47");
    assert.match(await current(), /Only line 47/);
    assert.equal(await page.locator(".cuePin").count(), 5);
    assert.equal(await page.locator(".densityBars i").count(), 96);
    assert.equal(await filter("Speed").locator("option").count(), 6);
    await filter("Speed").selectOption("1.5");
    await filter("Jump to question").selectOption("3");
    assert.match(await current(), /Only line 5\b/);
    await page.locator(".cuePin").nth(2).click();
    assert.match(await current(), /Only line 4\b/);
    // Seek and playback events are asynchronous. Anchor this test to a settled
    // position, then freeze the clock to measure the actual change in seconds.
    await page.waitForFunction(() => {
      const a = document.querySelector("audio");
      return !a.seeking && a.readyState >= 2 && a.currentTime > 4.05 && a.currentTime < 5;
    });
    const anchor = await page.locator("audio").evaluate(a => { a.pause(); return a.currentTime; });
    const waitForSeek = expected => page.waitForFunction(t => {
      const a = document.querySelector("audio");
      return !a.seeking && Math.abs(a.currentTime - t) < 0.04;
    }, expected);
    await button("+10s").click();
    await waitForSeek(anchor + 10);
    assert((await clock()) >= 14);
    await button("−10s").click();
    await waitForSeek(anchor);
    assert((await clock()) < 8);
    await page.locator("audio").evaluate(a => a.play());
    await page.dispatchEvent("#lines", "wheel");
    const follow = page.getByRole("checkbox", { name: "Follow audio" });
    assert.equal(await follow.isChecked(), false);
    await follow.check();
    assert.equal(await follow.isChecked(), true);
    await button("Close").click();
    await page.waitForSelector("#listenBar:not([hidden])");
    assert.equal(await page.inputValue("#search"), "Atlas Only");
    assert(await page.locator("#hit-47").isVisible());
    assert.equal(await page.locator("#paper").evaluate(node => node.scrollTop), pos);
    await button("Pause").click();
    await button("Play").click();
    await page.click("#translate");
    await button("返回播放").click();
    await button("关闭").click();
    await button("停止播放").click();
    await page.click("#translate");
    await goto("sessions");
    await query("Beacon Only");
    await page.getByRole("button", { name: /See every match/ }).click();
    assert.equal(await page.locator("#content .segment").count(), 50);
    await page.locator("#content .segment").nth(11).click();
    assert.equal(await speed(), 1.5);
    await page.setViewportSize({ width: 360, height: 710 });
    assert(await page.evaluate(() => document.querySelector("#drawer").scrollWidth <= 360));
    await page.keyboard.press("Escape");
    await button("Stop").click();
    await page.click("#translate");
    await button("目录与搜索").click();
    await button("逐条转写 · 50").click();
    assert(await page.locator("#hit-0").isVisible());
    assert(await page.evaluate(() => document.body.scrollWidth <= 360));
    assert.deepEqual(errors, []);
    console.log("Offline search, practice return and transcript playback passed.");
  } finally { await browser.close(); }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
