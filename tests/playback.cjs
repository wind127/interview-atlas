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

// Eighteen playable sessions plus a text-only one exercise scope changes without any private files.
function buildLibrary() {
  const list = Array.from({length: 18}, (_, index) => {
    const id = (index + 1).toString(16).padStart(12, "0"), audio = "02-audio/" + id + ".wav";
    fs.writeFileSync(path.join(output, audio), wave);
    return {...session, id, audio, name: "Synthetic session " + index,
      cards: [{q: "First cue?", topic: "Demo", t: 2.35}, {q: "Second cue?", topic: "Demo", t: 35}],
      segments: [
        {start: 2.35, end: 4, text: "First cue?"},
        {start: 9, end: 14, text: "Long interval"},
        {start: 10, end: 11, text: "Short overlap"},
        ...Array.from({length: 60}, (_, i) => ({
          start: i + 20, end: i + 21, text: i === 15 ? "Second cue?" : "Sentence " + i
        }))
      ]
    };
  });
  const textOnly = {...session, id: "ffeeffeedd00", name: "No audio", audio: null};
  const library = path.join(output, "library.html");
  fs.writeFileSync(library, html.replace(original, () => JSON.stringify({...payload, sessions: [...list, textOnly]})));
  return {list, textOnly, url: pathToFileURL(library).href};
}

async function checkLibrary(page) {
  const {list, textOnly, url} = buildLibrary();
  const audio = page.locator("#transport audio");
  const button = (scope, name) => page.locator(scope).getByRole("button", {name, exact: true}).first();
  const close = () => button("#drawer", "Close").click();
  const current = page.locator("#lines [aria-current]");
  const follow = page.getByRole("checkbox", {name: "Follow audio"});
  const keep = scope => page.locator(scope).getByRole("checkbox", {name: "Keep playing across sessions"});
  const scope = id => page.getByRole("combobox", {name: "Session scope"}).selectOption(id);
  const waitTime = (time, owner = page) => owner.waitForFunction(t => {
    const a = document.querySelector("#transport audio");
    return a && a.readyState >= 1 && a.paused && !a.seeking && Math.abs(a.currentTime - t) < .005;
  }, time);
  const waitPlaying = index => page.waitForFunction(id => {
    const a = document.querySelector("#transport audio");
    return a && a.src.endsWith(id + ".wav") && !a.paused && !a.seeking && a.currentTime > 2.36;
  }, list[index].id);
  const mobile = async () => {
    for (const [width, height] of [[375,780], [320,568], [740,360]]) {
      await page.setViewportSize({width, height});
      const dimensions = await page.evaluate(() => {
        const nodes = document.querySelectorAll("body, #drawer, #transport, #drawerTools, #lines, #listenBar, .sourceRow");
        return {overflow: [...nodes].filter(n => n.scrollWidth > n.clientWidth).map(n => n.id || n.className || n.tagName),
          lines: document.querySelector("#lines").clientHeight};
      });
      assert.deepEqual(dimensions.overflow, [], width + " px viewport");
      if (await page.locator("#drawer").isVisible()) {
        assert(dimensions.lines >= 90, "transcript height " + dimensions.lines + " at width " + width);
        await page.dispatchEvent("#lines", "touchmove");
        assert(!(await follow.isChecked()));
        await follow.check();
      }
    }
    await page.setViewportSize({width: 1280, height: 720});
  };
  await page.setViewportSize({width: 1280, height: 720});
  await page.goto(url + "#audio");
  const rows = page.locator(".sourceRow:not(.headers)");
  const rowAudio = page.locator(".sourceRow audio");
  assert.equal(await rowAudio.count(), list.length);
  assert.equal(await rows.last().locator("audio, a").count(), 0);
  assert(await rowAudio.evaluateAll(nodes => nodes.every(a => a.controls && a.preload === "none" && a.paused)));
  await mobile();
  for (let i = 0; i < list.length; i++) {
    const row = rows.nth(i), src = new URL(list[i].audio, url).href;
    assert.equal(await row.getByRole("link", {name: "Open audio"}).getAttribute("href"), src);
    const href = await row.locator("a[download]").getAttribute("href");
    assert.equal(href, src);
    assert(fs.readFileSync(new URL(href)).equals(wave));
  }
  assert.equal(await rows.first().locator("a[download]").getAttribute("target"), "_blank");
  // Chromium may ignore download between opaque file: origins. Check the same-origin target
  // and its bytes separately. Browser-managed downloads bypass request mocks when offline.
  const hosted = await page.context().newPage();
  try {
    const origin = "http://127.0.0.1:8123/";
    await hosted.route(origin + "**", route => {
      const request = route.request().url();
      if (request === origin + "library.html") return route.fulfill({path: path.join(output, "library.html")});
      if (request === origin + list[0].audio) return route.fulfill({contentType: "audio/wav", body: wave});
      return route.abort();
    });
    await hosted.goto(origin + "library.html#audio");
    const link = hosted.locator(".sourceRow a[download]").first();
    const [download] = await Promise.all([hosted.waitForEvent("download", {timeout: 5000}), link.click()]);
    assert.equal(download.url(), origin + list[0].audio);
  } finally { await hosted.close(); }
  await rowAudio.nth(0).evaluate(a => a.play());
  await rowAudio.nth(1).evaluate(a => a.play());
  assert(await rowAudio.nth(0).evaluate(a => a.paused));
  await rows.first().getByRole("button", {name: "Listen"}).click();
  await page.waitForFunction(() => !document.querySelector("#transport audio").paused);
  assert(await rowAudio.nth(1).evaluate(a => a.paused));
  await close();
  await button("#listenBar", "Pause").waitFor();
  await rowAudio.nth(1).evaluate(a => a.play());
  assert(await audio.evaluate(a => a.paused && !a.hasAttribute("src")));
  assert(await page.locator("#listenBar").isHidden());
  await rowAudio.nth(1).evaluate(a => a.pause());

  for (const record of list) {
    await page.goto(url + "#id=" + record.id + "&t=2.35");
    await page.waitForFunction(id => document.querySelector("#transport audio")?.src.endsWith(id + ".wav"), record.id);
    await waitTime(2.35);
    assert.equal(await page.locator("#record").innerText(), record.name);
    assert.equal(await page.locator("#lines .segment").count(), record.segments.length);
    assert.equal(await page.locator(".cuePin").count(), record.cards.length);
    assert.match(await current.innerText(), /First cue/);
    assert.equal(await page.locator("#transport").getByRole("link", {name: "Open audio"}).getAttribute("href"),
      new URL(record.audio, url).href);
  }
  const slider = page.getByRole("slider", {name: "Transcript density"});
  await slider.press("ArrowRight");
  await waitTime(2.45);
  await slider.press("ArrowLeft");
  await waitTime(2.35);
  const seek = async time => {
    await audio.evaluate((a, t) => { a.currentTime = t; }, time);
    await waitTime(time);
  };
  await seek(6.5);
  assert.equal(await current.count(), 0);
  await seek(10.5);
  assert.match(await current.innerText(), /Short overlap/);
  await seek(12.5);
  assert.match(await current.innerText(), /Long interval/);
  await seek(0);
  assert.equal(await current.count(), 0);
  await slider.press("ArrowLeft");
  await waitTime(0);
  await seek(90);
  await slider.press("ArrowRight");
  await waitTime(90);
  await seek(35);
  assert(await follow.isChecked());
  await page.locator("#lines .segment").first().press("PageDown");
  assert(!(await follow.isChecked()));
  await follow.check();
  await mobile();
  await close();

  await page.goto(url + "?private-search#bank");
  await scope(list[0].id);
  await waitTime(0);
  assert(await page.locator("#listenBar").isHidden());
  assert(await audio.evaluate(a => a.preload === "metadata"));
  await page.locator("#content .jump").first().click();
  await waitPlaying(0);
  await audio.evaluate(a => { window.originalAudio = a; window.originalTime = a.currentTime; });
  const before = await page.evaluate(() => window.attempts);
  await close();
  await button(".editTools", "Read transcript").click();
  assert(await audio.evaluate(a => a === window.originalAudio && !a.paused && a.currentTime >= window.originalTime));
  assert.equal(await page.evaluate(() => window.attempts), before);
  await audio.evaluate(a => a.pause());
  await seek(35);
  await close();
  await button(".editTools", "Read transcript").click();
  await waitTime(2.35);
  assert.equal(await page.evaluate(() => window.attempts), before);
  await slider.press("ArrowRight");
  await waitTime(2.45);
  const clip = page.getByRole("link", {name: "Current clip"});
  assert.equal(await clip.getAttribute("href"), url + "#id=" + list[0].id + "&t=2.45");
  assert.equal(await clip.getAttribute("rel"), "noopener noreferrer");
  const [opened] = await Promise.all([page.waitForEvent("popup"), clip.click()]);
  try {
    await waitTime(2.45, opened);
    assert.equal(await opened.locator("#record").innerText(), list[0].name);
    await opened.reload();
    await waitTime(2.45, opened);
  } finally { await opened.close(); }
  await close();
  await button("#listenBar", "Play").click();
  await waitPlaying(0);
  await scope(list[1].id);
  await waitTime(0);
  assert(await audio.evaluate(a => a.src.endsWith("2.wav") && a.preload === "metadata"));
  assert(await page.evaluate(() => window.originalAudio.paused && !window.originalAudio.hasAttribute("src")));
  assert.equal(await page.locator("#listenBar strong").innerText(), list[1].name);
  await mobile();
  await button("#listenBar", "Return to audio").click();
  assert.equal(await page.locator("#record").innerText(), list[1].name);
  await keep("#clipTools").check();
  await page.locator("#lines .segment").first().click();
  await waitPlaying(1);
  await close();
  assert(await keep("#listenBar").isChecked());
  await scope(list[2].id);
  await waitPlaying(1);
  assert.equal(await page.locator("#listenBar strong").innerText(), list[1].name);
  await keep("#listenBar").uncheck();
  await scope(textOnly.id);
  assert(await page.locator("#listenBar").isHidden());
  assert(await audio.evaluate(a => a.paused && !a.hasAttribute("src")));

  // Pasting a timestamp in this very tab must override background playback.
  for (const [seconds, index] of [[41.25, ""], [35, "&card=1"], [41.25, "&card=0"]]) {
    await page.goto(url + "#bank");
    await scope(list[0].id);
    await page.locator("#content .jump").first().click();
    await waitPlaying(0);
    await close();
    await page.goto(url + "#id=" + list[0].id + "&t=" + seconds + index);
    await page.waitForSelector("#drawer[open]");
    await waitTime(seconds);
    assert(await audio.evaluate(a => a.paused));
    assert.match(await current.innerText(), seconds === 35 ? /Second cue/ : /Sentence 21/);
    await close();
  }
}

async function check() {
  const browser = await chromium.launch({headless: true, executablePath: process.env.ATLAS_BROWSER || undefined,
    args: ["--disable-background-networking", "--disable-sync", "--mute-audio"]});
  try {
    const contextBrowser = await browser.newContext({offline: true});
    const page = await contextBrowser.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", req => { if (!req.url().startsWith("file:")) errors.push(req.url()); });
    await page.context().route(/^https?:/, route => route.abort());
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
    await checkLibrary(page);
    assert.deepEqual(errors, []);
    console.log("Row audio, deep links, quiet navigation, mobile, session changes and playback recovery passed.");
  } finally { await browser.close(); }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
