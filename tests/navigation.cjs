// Same-tab navigation, edits and playback on a fully synthetic offline reader.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-navigation-"));
const url = pathToFileURL(path.join(work, "index.html")).href;
const sessions = ["Maple", "Orchid"].map((name, index) => {
  const id = String(index + 1).padStart(12, "0");
  const cards = [0, 5, 10, 15, 45].map((t, i) => {
    const topic = !i && !index ? "Solo" : i === 2 ? "Other" : "Joint";
    return { t, q: name + " question " + i, a: "Example", topic, group: topic,
      category: "projects", tag: i === 1 || i === 3 ? "Priority" : "Normal" };
  });
  const segments = Array.from({length: 60}, (_, i) => ({
    start: i, end: i + 1, text: (cards.find(c => c.t === i)?.q || name) + " transcript " + i
  }));
  segments[8] = {start: 8.1254, end: 8.5, text: "Fractional cue"};
  return {id, name, cards, segments, duration: 60, audio: "02-audio/" + id + ".wav"};
});
execFileSync(process.env.PYTHON || "python", ["-X", "utf8", "-c", `
import json, pathlib, sys, wave
from interview_atlas.archive import reader_html
base = pathlib.Path(sys.argv[1])
records = json.load(sys.stdin)
(base / "02-audio").mkdir()
for record in records:
    with wave.open(str(base / record["audio"]), "wb") as track:
        track.setparams((1, 1, 8000, 0, "NONE", ""))
        track.writeframes(bytes([128]) * (8000 * record["duration"]))
(base / "index.html").write_text(reader_html(records, {}, None), encoding="utf-8")
`, work], {input: JSON.stringify(sessions)});

async function check() {
  const browser = await chromium.launch({headless: true, executablePath: process.env.ATLAS_BROWSER || undefined,
    args: ["--disable-background-networking", "--disable-sync", "--mute-audio"]});
  try {
    const page = await browser.newPage({offline: true});
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", r => { if (!r.url().startsWith("file:")) errors.push(r.url()); });
    await page.route(/^https?:/, route => route.abort());
    page.setDefaultTimeout(8000);
    const button = name => page.getByRole("button", {name, exact: true}).first();
    const select = name => page.getByRole("combobox", {name, exact: true});
    const nav = mode => page.click('#rail [data-mode="' + mode + '"]');
    const query = async text => { await page.fill("#search", text); await page.press("#search", "Enter"); };
    const edit = async fields => {
      await button("Edit card").click();
      for (const [key, value] of Object.entries(fields)) await page.fill("#field-" + key, String(value));
      await button("Apply changes").click();
    };
    const fresh = async hash => { await page.goto("about:blank"); await page.goto(url + "#" + hash); };
    const audio = page.locator("#transport audio");
    const close = () => page.click("#drawerTitle .square");
    const play = async () => {
      await page.click(".sheet .jump");
      await page.waitForFunction(() => {
        const a = document.querySelector("#transport audio");
        return !a.paused && !a.seeking && a.readyState >= 2;
      });
    };
    const pause = () => audio.evaluate(a => { a.pause(); return a.currentTime; });
    const privacy = async () => {
      const exposed = await page.evaluate(() => location.hash + document.title + JSON.stringify(history.state));
      assert.doesNotMatch(exposed, /Priority|Joint|Orchid|Maple|draft|transcript/);
    };

    // A topic can move or disappear when another card is merged into it.
    await fresh("bank?topic=1");
    await select("Topics").selectOption("Solo");
    await nav("bank");
    await edit({topic: "Joint"});
    await page.goBack();
    assert.match(await page.innerText("#content [role=status]"), /previous topic/);
    await page.goBack();
    assert.equal(await select("Topics").inputValue(), "Joint");
    assert.equal(await page.innerText(".question"), "Maple question 1");
    await nav("bank");
    await query("Solo");
    assert.equal(await page.innerText(".categoryAlias mark"), "Solo");
    assert.equal(await page.innerText("#choices small mark"), "Solo");
    await button("Read multiple").click();
    assert.match(await page.innerText("summary .categoryAlias"), /Original group.*Solo/);

    // Reordering and deleting a card should affect both menus without seeking.
    await fresh("bank?pick=1");
    await play();
    const paused = await pause();
    await close();
    await edit({t: 18, q: "Revised"});
    await page.goBack();
    assert.equal(await page.innerText(".question"), "Revised");
    await page.goForward();
    await button("Return to audio").click();
    assert.equal(await audio.evaluate(a => a.paused && a.currentTime), paused);
    assert.match(await page.locator(".cuePin").nth(3).getAttribute("aria-label"), /00:18.*Revised/);
    assert.match(await page.locator(".densityLabel option").nth(4).innerText(), /00:18.*Revised/);
    await close();
    await button("Edit card").click();
    await page.click("#editor .remove");
    await page.click("#confirm .action");
    await button("Return to audio").click();
    assert.equal(await page.locator(".cuePin").count(), 4);
    assert.doesNotMatch(await page.innerText(".densityLabel"), /Revised/);
    await close();
    await page.goBack();
    assert.match(await page.innerText("#content [role=status]"), /deleted/);

    // A visit retains both the practice return path and explicit empty views.
    await fresh("bank");
    await select("Session scope").selectOption(sessions[0].id);
    await select("Tag").selectOption("Priority");
    await query("Maple");
    await page.locator("#choices button").nth(1).click();
    await page.click(".titleRow .action");
    await page.fill(".quiz textarea", "private draft");
    await button("Reveal answer").click();
    await page.goBack();
    await page.goForward();
    assert.equal(await page.inputValue(".quiz textarea"), "private draft");
    assert(await page.locator(".quiz .answer").isVisible());
    await privacy();
    await button("Back to question bank").click();
    assert.equal(await page.inputValue("#search"), "Maple");
    assert.equal(await select("Tag").inputValue(), "Priority");
    assert.equal(await page.innerText(".question"), "Maple question 3");
    await query("transcript");
    await button("Read multiple").click();
    await nav("home");
    await page.goBack();
    assert.equal(await button("Read multiple").getAttribute("aria-pressed"), "true");
    assert(await page.locator(".noResults").isVisible());
    await privacy();

    await fresh("review?session=" + sessions[1].id);
    await page.click(".reviewDirectory summary");
    await nav("reports");
    await page.goBack();
    assert(await page.locator(".reviewDirectory").evaluate(el => el.open));
    assert.equal(await page.innerText("h1"), "Orchid");
    await nav("topics");
    const pair = page.locator(".pair select");
    await pair.first().selectOption("2");
    await pair.last().selectOption("4");
    const choices = () => pair.evaluateAll(nodes => nodes.map(e => e.value));
    await nav("reports");
    await page.goBack();
    assert.deepEqual(await choices(), ["2", "4"]);
    await button("Practice topic").click();
    await page.goBack();
    await page.goForward();
    await button("View topic").click();
    assert.deepEqual(await choices(), ["2", "4"]);

    for (const keep of [false, true]) {
      await fresh("bank?scope=" + sessions[0].id);
      for (const reset of ["Clear search", "Keep filters"]) {
        await query("Orchid");
        await button("Search all").click();
        await play();
        await page.locator("#clipTools input").setChecked(keep);
        await close();
        await button(reset).click();
        assert.equal(await page.innerText("#listenBar strong"), keep ? "Orchid" : "Maple");
        assert.equal(await audio.evaluate(a => a.paused), !keep);
      }
      if (keep) {
        await pause();
        await page.click("#clear");
        await page.click(".editTools .readContext");
        assert.match(await page.innerText("#transport strong"), /Paused.*Orchid/);
      }
    }

    // The explicitly opened line owns the bookmark and new card while audio continues.
    await fresh("bank");
    await play();
    await close();
    await page.locator("#choices button").nth(4).click();
    await page.click(".editTools .readContext");
    assert(await audio.evaluate(a => !a.paused && a.currentTime < 40));
    assert.match(await page.innerText("#lines [data-reading]"), /transcript 45/);
    assert.match(await page.getByRole("link", {name: "Current clip"}).getAttribute("href"), /&t=45$/);
    await page.click("#drawerTitle .readLink");
    assert.equal(await page.inputValue("#field-q"), "Maple question 4 transcript 45");
    assert.equal(await page.inputValue("#field-t"), "45");
    assert.match(await page.innerText("#editor"), /Line 46.*45 seconds/);

    for (const t of [8.1254, 8.4997]) {
      await fresh("id=" + sessions[0].id + "&t=" + t);
      for (let i = 0; i < 2; i++) {
        await page.waitForFunction(() => {
          const a = document.querySelector("#transport audio");
          return a.readyState >= 1 && !a.seeking;
        });
        assert.equal(await page.innerText("#lines [aria-current] span"), "Fractional cue");
        assert.equal(await page.getByRole("link", {name: "Current clip"}).getAttribute("href"), page.url());
        if (!i) await page.reload();
      }
    }
    assert.deepEqual(errors, []);
    console.log("Same-tab navigation, editing, scoped playback and precise clip links passed.");
  } finally {
    await browser.close();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
