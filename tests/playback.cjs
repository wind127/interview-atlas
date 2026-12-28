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
function silence(seconds) {
  const wave = Buffer.alloc(44 + 8000 * seconds, 128);
  wave.write("RIFF"); wave.writeUInt32LE(wave.length - 8, 4); wave.write("WAVEfmt ", 8);
  wave.writeUInt32LE(16, 16); wave.writeUInt16LE(1, 20); wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(8000, 24); wave.writeUInt32LE(8000, 28);
  wave.writeUInt16LE(1, 32); wave.writeUInt16LE(8, 34);
  wave.write("data", 36); wave.writeUInt32LE(wave.length - 44, 40);
  return wave;
}
const wave = silence(session.duration);
const audioFile = path.join(output, session.audio);
fs.mkdirSync(path.dirname(audioFile), {recursive: true});
fs.writeFileSync(audioFile, wave);

// Eighteen playable sessions plus a text-only one exercise scope changes without any private files.
function buildLibrary() {
  const list = Array.from({length: 18}, (_, index) => {
    const id = (index + 1).toString(16).padStart(12, "0"), audio = "02-audio/" + id + ".wav";
    fs.writeFileSync(path.join(output, audio), wave);
    return {...session, id, audio, name: "Synthetic session " + index,
      legacyId: String(index+1), reviewText: "# Review " + index,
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
  const textOnly = {...session, id: "ffeeffeedd00", legacyId: "19", name: "No audio", audio: null};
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
  assert.equal(await rows.last().locator("audio, .actions a").count(), 0);
  assert.equal(await rows.last().locator(".actions").innerText(), "Unavailable");
  assert(await rowAudio.evaluateAll(nodes => nodes.every(a => a.controls && a.preload === "none" && a.paused)));
  await mobile();
  for (let i = 0; i < list.length; i++) {
    const row = rows.nth(i), src = new URL(list[i].audio, url).href;
    const read = row.getByRole("link", {name: "Read alongside audio"});
    assert.equal(await read.getAttribute("href"), url + "#id=" + list[i].id + "&t=0");
    assert.equal(await read.getAttribute("target"), "_blank");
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
  // Reading in another session leaves the opted-in background player intact.
  await button(".editTools", "Read transcript").click();
  assert.equal(await page.locator("#record").innerText(), list[2].name);
  await waitPlaying(1);
  assert.equal(await clip.getAttribute("href"), url + "#id=" + list[2].id + "&t=2.35");
  await close();
  assert.equal(await page.locator("#listenBar strong").innerText(), list[1].name);
  await button("#listenBar", "Return to audio").click();
  await waitPlaying(1);
  assert.equal(await page.locator("#record").innerText(), list[1].name);
  assert(await audio.isVisible());
  await close();
  await keep("#listenBar").uncheck();
  await scope(textOnly.id);
  assert(await page.locator("#listenBar").isHidden());
  assert(await audio.evaluate(a => a.paused && !a.hasAttribute("src")));

  // History restores the same scope and player pairing as a manual switch.
  await scope(list[1].id);
  await scope(list[0].id);
  await page.locator("#content .jump").first().click();
  await waitPlaying(0);
  // The dialog's close notification is queued. Force it to arrive after
  // history has changed sessions, independently of browser scheduling.
  await page.evaluate(() => {
    const drawer = document.querySelector("#drawer"), finish = drawer.onclose;
    drawer.onclose = () => { window.finishClose = () => { drawer.onclose = finish; finish(); }; };
  });
  await close();
  await page.goBack();
  await page.waitForFunction(id => document.querySelector("#transport audio")?.src.endsWith(id + ".wav"), list[1].id);
  await page.waitForFunction(() => !!window.finishClose);
  await page.evaluate(() => window.finishClose());
  assert(await audio.evaluate((a,id) => a.src.endsWith(id + ".wav"),list[1].id), "Late close must not release the next session");
  // Also run the native browser order with no interception.
  await waitTime(0);
  assert.equal(await page.locator("#listenBar strong").innerText(), list[1].name);
  await scope(list[0].id);
  await page.locator("#content .jump").first().click();
  await waitPlaying(0);
  await close();
  await page.goBack();
  await page.waitForFunction(id => document.querySelector("#transport audio")?.src.endsWith(id + ".wav"), list[1].id);
  await waitTime(0);
  assert.equal(await page.locator("#listenBar strong").innerText(), list[1].name);

  // Back also works directly from an open, playing drawer.
  await scope(list[0].id);
  await page.locator("#content .jump").first().click();
  await waitPlaying(0);
  await page.goBack();
  await page.waitForFunction(id => document.querySelector("#transport audio")?.src.endsWith(id + ".wav"), list[1].id);
  await waitTime(0);
  assert(await page.locator("#drawer").isHidden());
  assert(await page.locator("#listenBar").isVisible());
  assert.equal(await page.locator("#listenBar strong").innerText(), list[1].name);

  // Selecting text should neither start playback nor open a reader.
  const drag = async locator => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    await page.mouse.move(box.x + 2, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 60, box.y + 10, {steps:8});
    await page.mouse.up();
    assert(await page.evaluate(() => getSelection().toString().trim().length > 0));
  };
  await page.goto(url + "#bank?view=lines&scope=" + list[1].id);
  await page.waitForSelector("#content .lineHit");
  const calls = await page.evaluate(() => window.attempts);
  await drag(page.locator("#content .lineHit .segment > span").first());
  assert(!(await page.locator("#drawer").isVisible()));
  await page.locator("#content .lineHit .readContext").first().click();
  await waitTime(2.35);
  await drag(page.locator("#lines .segment > span").first());
  assert.equal(await page.evaluate(() => window.attempts), calls);
  await waitTime(2.35);
  await close();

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

  // Session names, the review directory, bookmarks and browser history all
  // follow the same policy as changing the scope. Passive browsing does not.
  const bar = page.locator("#listenBar"), title = bar.locator("strong");
  const expectPreloaded = async index => {
    await page.waitForFunction(id => document.querySelector("#transport audio")?.src.endsWith(id + ".wav"), list[index].id);
    await waitTime(0);
    assert(await bar.isVisible());
    assert.equal(await title.innerText(), list[index].name);
    assert.equal(await page.innerText("h1"), list[index].name);
    assert(await page.locator("#drawer").isHidden());
  };
  const startCard = async index => {
    await page.locator("#content .jump").first().click();
    await waitPlaying(index);
    await close();
    await button("#listenBar", "Pause").waitFor();
  };
  const navigate = hash => page.evaluate(value => { location.hash = value; }, hash);
  await page.goto(url + "?navigation#bank?view=multiple");
  const name = index => page.locator(".questionList .keyline").getByRole("link", {name:list[index].name, exact:true}).first();
  await startCard(0);
  await button("#listenBar", "Pause").focus();
  for (const next of ["Play", "Pause", "Play", "Pause"]) {
    await page.keyboard.press("Space");
    const toggle = button("#listenBar", next);
    await toggle.waitFor();
    assert(await toggle.evaluate(b => b === document.activeElement));
    assert.equal(await audio.evaluate(a => a.paused), next === "Play");
  }
  await name(1).hover();
  await waitPlaying(0);
  await audio.evaluate(a => { window.previous = a; });
  await name(1).click();
  await expectPreloaded(1);
  assert(await page.evaluate(() => window.previous.paused && !window.previous.hasAttribute("src")));
  await startCard(1);
  await page.locator("#choices .choice").nth(2).click();
  await expectPreloaded(2);
  await startCard(2);
  await page.goBack();
  await expectPreloaded(1);
  await startCard(1);
  await page.goForward();
  await expectPreloaded(2);
  await startCard(2);
  await navigate("id=1");
  await expectPreloaded(0);
  await startCard(0);
  await navigate("id=" + list[1].id);
  await expectPreloaded(1);
  await startCard(1);
  await page.goBack();
  await expectPreloaded(0);
  await page.goForward();
  await expectPreloaded(1);
  await startCard(1);
  await navigate("review?session=" + list[2].id);
  await expectPreloaded(2);
  await startCard(2);
  await navigate("review1");
  await expectPreloaded(0);
  await page.locator("#reader[open]").waitFor();
  assert.match(await page.innerText("#reader .modalBody"), /Review 0/);
  await page.keyboard.press("Escape");
  await page.locator("#reader").waitFor({state:"hidden"});
  await startCard(0);
  await navigate("id=19");
  await page.getByRole("heading", {name:textOnly.name}).waitFor();
  assert(await bar.isHidden());
  assert(await audio.evaluate(a => a.paused && !a.hasAttribute("src")));

  await navigate("bank?view=multiple");
  await name(0).waitFor();
  await startCard(0);
  await keep("#listenBar").check();
  await audio.evaluate(a => { window.previous = a; window.before = a.currentTime; });
  await name(1).click();
  for (const action of [() => navigate("id=3"), () => page.goBack(), () => page.goForward(), () => navigate("id=19")]) {
    await action();
    await page.waitForFunction(() => document.querySelector("h1")?.textContent ===
      (location.hash === "#id=19" ? "No audio" : location.hash === "#id=3" ? "Synthetic session 2" : "Synthetic session 1"));
    await waitPlaying(0);
    assert.equal(await title.innerText(), list[0].name);
    assert(await audio.evaluate(a => a === window.previous && a.currentTime >= window.before));
  }
  await navigate("id=2&t=35&card=1");
  await waitTime(35);
  assert.equal(await page.innerText("#record"), list[1].name);
  assert.match(await current.innerText(), /Second cue/);
  await close();
}

async function checkDuplicateClips(page) {
  const record = {...session, legacyId:"7",
    cards:["First", "Second"].map(q => ({t:10, topic:"Repeated", q})),
    segments:["First", "Second"].map(text => ({start:10, end:18, text}))};
  const fixture = (name, data) => {
    const filename = path.join(output, name + ".html");
    fs.writeFileSync(filename, html.replace(original, () => JSON.stringify({...payload, sessions:[data]})));
    return pathToFileURL(filename).href;
  };
  const url = fixture("duplicates", record);
  const current = page.locator("#lines [aria-current] span");
  const clip = page.getByRole("link", {name:"Current clip"});
  const verify = async (line, time) => {
    await page.waitForFunction(t => {
      const a = document.querySelector("#transport audio");
      return a && a.readyState >= 1 && !a.seeking && a.paused && Math.abs(a.currentTime - t) < .005;
    }, time);
    assert.equal(await current.innerText(), line);
  };
  await page.goto(url + "#id=7&t=10&card=1");
  await verify("Second", 10);
  const second = await clip.getAttribute("href");
  assert(!/Second|First/.test(second));
  const copy=fixture("edited-copy",{...record,cards:[record.cards[1]],reviewCues:[[10,0],[10,1]]});
  // An old bookmark can outlive both its ordinal and the card itself.
  await page.goto(copy+"#id=7&t=10&card=0");
  await verify("First",10);
  await page.goto(copy+"#id=7&t=10&card=1");
  await verify("Second",10);
  await page.goto(copy+new URL(second).hash.replace("card=1","card=0"));
  await verify("Second",10);
  await page.goto(second);
  await page.reload();
  await verify("Second", 10);
  const changed = fixture("reordered", {...record, segments:record.segments.slice().reverse()});
  await page.goto(changed + new URL(second).hash);
  await verify("Second", 10); // Stale row index, fall back to the first exact timestamp.
  const wrongTime = new URL(second);
  wrongTime.hash = wrongTime.hash.replace("t=10", "t=19");
  await page.goto(wrongTime.href);
  await page.waitForFunction(() => document.querySelector("#transport audio")?.currentTime === 19);
  assert.equal(await current.count(), 0);
  await page.goto(url + "#id=7&t=10&card=0");
  await verify("First", 10);
  const overlap=fixture("overlap", {...record,segments:[...record.segments,
    {start:12,end:13,text:"Short overlap"}]});
  await page.goto(overlap + "#id=7&t=10&card=0");
  await verify("First", 10);
  for (const [time,text] of [[11.9,"First"],[12.25,"Short overlap"],[13.3,"First"]]) {
    await page.locator("#transport audio").evaluate((a,t)=>a.currentTime=t,time);
    await page.waitForFunction(q=>document.querySelector("#lines [aria-current] span")?.textContent===q,text);
    await verify(text,time);
  }
  assert.match(await clip.getAttribute("href"),/&line=0\./);
  for(const [i,lines] of [["Why retry now?","Q: Why?"],["为什么重试？","问：为什么？"]].entries()){
    const pairs=fixture("prefix"+i,{...record,
      cards:lines.map(q=>({t:10,topic:"Prefix",q:q.replace(/^Q: |^问：/,"")})),
      segments:lines.map(text=>({start:10,end:18,text}))});
    for(const [j,line] of lines.entries()){
      await page.goto(pairs+"#id=7&t=10&card="+j);
      await verify(line,10);
    }
  }
  await page.goto(url + "#id=7&t=10&card=0");
  await verify("First", 10);
  await page.getByRole("slider").press("ArrowRight");
  await verify("First", 10.1);
  const first = await clip.getAttribute("href");
  assert(!/Second|First/.test(first));
  await page.goto(first);
  await page.reload();
  await verify("First", 10.1);
  await page.getByRole("combobox", {name:"Jump to question"}).selectOption("1");
  await page.waitForFunction(() => !document.querySelector("#transport audio").paused);
  await page.locator("#transport audio").evaluate(a => a.pause());
  assert.equal(await current.innerText(), "Second");
  await page.keyboard.press("Escape");
  await page.locator("#listenBar").getByRole("button", {name:"Return to audio"}).click();
  assert.equal(await current.innerText(), "Second");
  await page.keyboard.press("Escape");
  await page.locator("#listenBar").getByRole("button", {name:"Stop"}).click();
  const repeated = fixture("repeated", {...record, cards:record.cards.map(c => ({...c, q:"Repeated?"})),
    segments:record.segments.map(s => ({...s, text:"Repeated? " + s.text}))});
  await page.goto(repeated + "#id=7&t=10&card=1");
  await verify("Repeated? Second", 10);
  await page.goto(await clip.getAttribute("href"));
  await page.reload();
  await verify("Repeated? Second", 10);
  await page.keyboard.press("Escape");
  for (const audio of [null,"02-audio/missing.wav"]) {
    const limited = fixture(audio ? "unavailable" : "bounded", {...record, audio, duration:60});
    await page.goto(limited + "#id=7&t=99999");
    if (audio) await page.getByRole("button", {name:"Dismiss"}).click();
    const slider = page.getByRole("slider");
    assert.equal(await slider.inputValue(),"60");
    assert.equal(await slider.getAttribute("aria-valuetext"),"01:00.0");
    assert.equal(await clip.getAttribute("href"),limited+"#id="+record.id+"&t=60");
    await slider.press("ArrowLeft");
    assert.equal(await clip.getAttribute("href"),limited+"#id="+record.id+"&t=59.9");
  }
  const plain = fixture("plain", {...record, audio:null, cards:[],
    segments:record.segments.map(l => ({...l, start:0, end:0}))});
  await page.goto(plain + "#bank?view=lines");
  await page.click("#hit-1");
  assert.equal(await current.innerText(), "Second");
  await page.goto(await clip.getAttribute("href"));
  await page.reload();
  assert.equal(await current.innerText(), "Second");
}

// A single silent file backs all sessions. 235 of 332 targets land in gaps,
// including a question whose text matches a cue starting just after the bookmark.
async function checkPositions(page) {
  const duration = 4000, media = "02-audio/long.wav";
  fs.writeFileSync(path.join(output, media), silence(duration));
  const records = Array.from({length: 18}, (_, i) => {
    const segments = Array.from({length: 200}, (_, n) => ({
      start: 20 * n + 4.096, end: 20 * n + 14, text: "Line " + n + (n === 181 ? " long".repeat(500) : "")
    }));
    const cards = Array.from({length: i < 8 ? 19 : 18}, (_, k) => {
      const line = k ? 10 * k + 1 : 0;
      const inside = [0, 3, 7, 9, 14].includes(k) || (k === 15 && i < 7);
      const t = line * 20 + (inside ? 5.33 : k === 2 ? 4.09 : 4);
      return {q: k === 1 ? segments[line].text : "Question " + k + "?", topic: "Demo", t};
    });
    return {...session, id: (i + 1).toString(16).padStart(12, "0"), name: "Example " + i,
      audio: media, duration, cards, segments};
  });
  const filename = path.join(output, "positions.html"), url = pathToFileURL(filename).href;
  fs.writeFileSync(filename, html.replace(original, () => JSON.stringify({...payload, sessions: records})));
  const audio = page.locator("#transport audio"), drawer = page.locator("#drawer");
  const close = () => drawer.getByRole("button", {name: "Close", exact: true}).click();
  const follow = drawer.getByRole("checkbox", {name: "Follow audio"});
  const waitTime = time => page.waitForFunction(t => {
    const a = document.querySelector("#transport audio");
    return a && a.readyState >= 1 && a.paused && !a.seeking && Math.abs(a.currentTime - t) < .005;
  }, time);
  const visible = (index, owner = page) => owner.locator("#lines").evaluate((root, n) => {
    const row = root.querySelectorAll(".segment")[n].getBoundingClientRect();
    const box = root.getBoundingClientRect();
    return row.top < box.bottom && row.bottom > box.top;
  }, index);
  const scope = id => page.getByRole("combobox", {name: "Session scope"}).selectOption(id);
  await page.setViewportSize({width: 1460, height: 850});
  await page.goto(url + "#bank");
  await page.getByRole("button", {name: "Read multiple"}).click();
  const failures = [];
  let checked = 0, gaps = 0;
  for (const record of records) {
    await scope(record.id);
    const controls = page.locator(".questionList .readContext");
    assert.equal(await controls.count(), record.cards.length);
    for (const [k, card] of record.cards.entries()) {
      await controls.nth(k).evaluate(button => button.click());
      await waitTime(card.t);
      if (checked < 2) {
        const cue = record.segments.findIndex(seg => seg.end > card.t);
        for (const [width,height] of [[375,780],[740,360],[320,568],[1460,850]]) {
          await page.setViewportSize({width,height});
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          assert(await visible(cue), "Preserve the reading target on resize");
        }
      }
      const index = record.segments.findIndex(seg => seg.end > card.t);
      const expected = record.segments[index].start <= card.t ? index : -1;
      const result = await drawer.evaluate(root => ({
        name: root.querySelector("#record").textContent,
        active: [...root.querySelectorAll(".segment")].findIndex(row => row.hasAttribute("aria-current")),
        pins: root.querySelectorAll(".cuePin").length
      }));
      if (result.active !== expected || result.name !== record.name || result.pins !== record.cards.length ||
          !(await visible(index))) failures.push({session: record.name, k, index, expected, result});
      checked++;
      if (expected < 0) gaps++;
      await drawer.evaluate(root => new Promise(resolve => {
        root.addEventListener("close", () => resolve(), {once: true});
        root.querySelector("#drawerTitle .square").click();
      }));
    }
  }
  assert.deepEqual([checked, gaps], [332, 235]);
  assert.equal(await page.evaluate(() => window.attempts), 0);
  assert.equal(failures.length, 0, failures.length + " misplaced targets. First " + JSON.stringify(failures[0]));

  // While listening, opening the same line follows audio. Reading elsewhere
  // suspends follow without pausing, seeking, replacing or restarting audio.
  const first = records[0], read = page.locator(".questionList .readContext");
  await scope(first.id);
  await page.locator(".questionList .jump").first().click();
  await page.waitForFunction(() => {
    const a = document.querySelector("#transport audio");
    return !a.paused && !a.seeking && a.currentTime > 5.33;
  });
  await audio.evaluate(a => { window.playingAudio = a; window.playingTime = a.currentTime; });
  await close();
  await read.first().click();
  assert(await follow.isChecked());
  for (const [k, index] of [[7, 71], [4, 41]]) {
    await close();
    await read.nth(k).click();
    assert(await visible(index));
    assert(!(await follow.isChecked()));
    assert(await audio.evaluate(a => a === window.playingAudio && !a.paused &&
      a.currentTime >= window.playingTime && a.currentTime < 20));
    await follow.check();
    assert(await visible(0));
  }
  await close();
  await page.getByRole("button", {name: /^Transcript lines/}).click();
  await page.locator("#hit-35 + .readContext").click();
  assert(await visible(35));
  assert(!(await follow.isChecked()));
  assert.equal(await page.evaluate(() => window.attempts), 1);

  // A bookmarked gap scrolls without inventing an active cue. A paused seek
  // must survive closing the drawer even when playback never started.
  const bookmark = url + "#id=" + first.id + "&t=824";
  await page.goto(bookmark);
  await page.reload();
  await waitTime(824);
  assert(await visible(41));
  assert.equal(await page.locator("#lines [aria-current]").count(), 0);
  assert.equal(await drawer.getByRole("link", {name: "Current clip"}).getAttribute("href"), bookmark);
  const slider = drawer.getByRole("slider");
  await slider.evaluate(el => { el.value = 500; el.dispatchEvent(new Event("input")); });
  await waitTime(500);
  await close();
  const bar = page.locator("#listenBar");
  await bar.getByRole("button", {name: "Return to audio"}).click();
  await waitTime(500);
  assert(await visible(25));
  assert.equal(await page.locator("#lines [aria-current]").count(), 0);
  assert.equal(await page.evaluate(() => window.attempts), 0);

  for (const [time, index] of [[0, 0], [834, 42], [3999, 199], [3624, 181]]) {
    await page.goto(url + "#id=" + first.id + "&t=" + time);
    await waitTime(time);
    assert(await visible(index));
    assert.equal(await page.locator("#lines [aria-current]").count(), 0);
  }
  assert((await drawer.innerText()).includes("Automatic transcription"));
  const label = await drawer.locator(".segment").nth(181).getAttribute("aria-label");
  assert(label.includes(first.name) && label.includes("1:00:24"));
  for (const [width, height] of [[320,568], [740,360]]) {
    await page.setViewportSize({width, height});
    await page.reload();
    await waitTime(3624);
    assert(await visible(181));
    assert(await page.locator("#lines").evaluate(el => el.clientHeight >= 90 && el.scrollWidth <= el.clientWidth));
  }
  console.log("All 332 silent targets across 18 sessions passed, including 235 gaps.");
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
    await checkDuplicateClips(page);
    await checkPositions(page);
    assert.deepEqual(errors, []);
    console.log("Row audio, deep links, quiet navigation, mobile, session changes and playback recovery passed.");
  } finally { await browser.close(); }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
