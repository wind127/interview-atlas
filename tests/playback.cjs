// Offline browser regression for playback and independent transcript navigation.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-playback-"));
const input = path.join(work, "input"), output = path.join(work, "output");
fs.mkdirSync(input);
fs.writeFileSync(path.join(input, "sample.txt"), "Q: How did you decide?\nA: We measured.");
execFileSync(process.env.PYTHON || "python", ["-m", "interview_atlas", "build", input, "-o", output, "--offline"]);
const file = path.join(output, "index.html"), html = fs.readFileSync(file, "utf8");
const original = html.match(/<script type="application\/json" id="atlas">([\s\S]*?)<\/script>/)[1];
const payload = JSON.parse(original), session = payload.sessions[0];
session.duration = 90;
session.audio = "02-audio/sample.wav";
session.cards = [{q: "Which option?", topic: "Decision", t: 42, a: "The first."}];
session.segments = Array.from({length: 80}, (_, i) => ({
  start: i === 43 ? 42 : i, end: i + 1, text: "Excerpt " + i + (i === 42 ? " Which option?" : "")
}));
fs.writeFileSync(file, html.replace(original, () => JSON.stringify(payload)));
// Synthetic mono PCM. Two cues share a timestamp to exercise exact line selection.
const wave = Buffer.alloc(44 + 8000 * session.duration, 128);
wave.write("RIFF"); wave.writeUInt32LE(wave.length - 8, 4); wave.write("WAVEfmt ", 8);
wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
wave.writeUInt32LE(8000, 24); wave.writeUInt32LE(8000, 28);
wave.writeUInt16LE(1, 32); wave.writeUInt16LE(8, 34);
wave.write("data", 36); wave.writeUInt32LE(wave.length - 44, 40);
const audioFile = path.join(output, session.audio);
fs.mkdirSync(path.dirname(audioFile), {recursive: true});
fs.writeFileSync(audioFile, wave);

async function check() {
  const browser = await chromium.launch({headless: true, executablePath: process.env.ATLAS_BROWSER || undefined,
    args: ["--disable-background-networking", "--disable-sync", "--mute-audio"]});
  try {
    const page = await browser.newPage({offline: true});
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", req => { if (!req.url().startsWith("file:")) errors.push(req.url()); });
    await page.route(/^https?:/, route => route.abort());
    await page.addInitScript(() => {
      const play = HTMLMediaElement.prototype.play;
      window.attempts = 0;
      HTMLMediaElement.prototype.play = function () {
        window.attempts++;
        if (window.rejectPlay) return Promise.reject(new DOMException("Playback blocked", "NotAllowedError"));
        return play.call(this);
      };
    });
    const button = (name, scope = "body") => page.locator(scope).getByRole("button", {name, exact: true}).first();
    const attempts = () => page.evaluate(() => window.attempts);
    const audio = page.locator("#transport audio");
    const current = () => page.locator("#lines [aria-current]").innerText();
    const scroll = () => page.locator("#paper").evaluate(node => node.scrollTop);
    const fits = selector => page.locator(selector).evaluate(node => node.scrollWidth <= node.clientWidth);
    const playing = time => page.waitForFunction(t => {
      const a = document.querySelector("audio");
      return a && !a.paused && !a.seeking && a.currentTime > t && a.currentTime < t + 1;
    }, time);
    const silent = async (control, line, time) => {
      const before = await attempts();
      await control.click();
      await page.waitForFunction(t => {
        const a = document.querySelector("audio");
        return a && a.paused && !a.seeking && a.readyState >= 2 && Math.abs(a.currentTime - t) < .04;
      }, time);
      assert.equal(await attempts(), before);
      assert.match(await current(), new RegExp("Excerpt " + line + "\\b"));
      await button("Close", "#drawer").click();
      await page.waitForFunction(() => !document.querySelector("audio").hasAttribute("src"));
      assert(await page.locator("#listenBar").isHidden());
    };
    const closeAndStop = async () => {
      await button("Close", "#drawer").click();
      await button("Stop", "#listenBar").click();
      assert(await page.locator("#listenBar").isHidden());
      assert(await audio.evaluate(a => a.paused && !a.hasAttribute("src")));
    };
    const failed = async scope => {
      const link = page.locator(scope).getByRole("link", {name: "Open audio"});
      assert.equal(await link.getAttribute("href"), pathToFileURL(audioFile).href);
      assert(await button("Retry", scope).isVisible());
    };
    await page.goto(pathToFileURL(file).href);
    await page.click('#rail [data-mode="bank"]');
    await page.setViewportSize({width: 320, height: 610});
    assert(await fits(".sheet"));
    await silent(button("Read transcript", ".editTools"), 42, 42);
    await page.click(".jump");
    await playing(42);
    const anchor = await audio.evaluate(a => { a.pause(); return a.currentTime; });
    await button("Close", "#drawer").click();
    await button("Play", "#listenBar").waitFor();
    assert(await fits("#listenBar"));
    assert.equal(await audio.evaluate(a => a.currentTime), anchor);
    await button("Return to audio").click();
    assert(await audio.evaluate(a => a.paused));
    await button("Close", "#drawer").click();
    await button("Play", "#listenBar").click();
    await playing(anchor);
    await button("Stop", "#listenBar").click();
    await page.setViewportSize({width: 1280, height: 720});

    await page.fill("#search", "Excerpt");
    await page.press("#search", "Enter");
    await button("Next page").click();
    const context = page.locator("#hit-74 + .readContext");
    await context.scrollIntoViewIfNeeded();
    const before = await scroll();
    await silent(context, 74, 74);
    assert.equal(await scroll(), before);
    assert.equal(await page.inputValue("#search"), "Excerpt");
    await page.click("#hit-74");
    await playing(74);
    await closeAndStop();
    assert.equal(await scroll(), before);

    await page.click('#rail [data-mode="sessions"]');
    await page.fill("#search", "Excerpt");
    await page.press("#search", "Enter");
    await silent(button("View context"), 0, 0);
    await page.getByRole("button", {name: /See every match/}).click();
    await silent(page.locator("#content .readContext").nth(43), 43, 42);
    await page.locator("#content .segment").nth(42).click();
    await playing(42);
    // Decode error during playback. The failed audio must leave the selected line readable.
    await audio.dispatchEvent("error");
    await failed("#drawer");
    assert.match(await current(), /Excerpt 42/);
    await button("Retry").click();
    await playing(42);
    await closeAndStop();

    await page.evaluate(() => window.rejectPlay = true);
    await page.setViewportSize({width: 320, height: 610});
    await page.locator("#content .segment").nth(15).click();
    await failed("#drawer");
    assert(await fits("#transport"));
    assert.match(await current(), /Excerpt 15/);
    await button("Dismiss").click();
    assert(await page.locator("#drawer").isVisible());
    assert.equal(await page.locator("#lines .segment").count(), 80);
    await page.evaluate(() => window.rejectPlay = false);
    await page.locator("#lines .segment").nth(15).click();
    await playing(15);
    await audio.evaluate(a => a.pause());
    await button("Close", "#drawer").click();
    await page.evaluate(() => window.rejectPlay = true);
    await button("Play", "#listenBar").click();
    await failed("#listenBar");
    assert(await fits("#listenBar"));
    await page.evaluate(() => window.rejectPlay = false);
    await button("Retry", "#listenBar").click();
    await playing(15);
    await closeAndStop();
    assert.deepEqual(errors, []);
    console.log("Quiet transcript navigation, pause/resume, stop and playback recovery passed.");
  } finally { await browser.close(); }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
