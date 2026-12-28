// Synthetic screen-share to saved browser edits and a rebuilt offline question bank.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-screen-"));
const file = (...parts) => path.join(work, ...parts);
const video = file("input", "Share #1.mp4");
const source = pathToFileURL(video).href;
const algorithm = "OCR · Algorithm · 算法题";
const ai = "OCR · AI Coding";

// Mock only the media probe and OCR boundary. Run the same extractor, merge,
// checkpoints, export, edit validation and reuse logic as a command-line build.
const driver = String.raw`
import sys
from unittest.mock import patch
from interview_atlas.__main__ import main

frames = [
    (0, "算法题：整组六个\n给定整数数组，请返回能被六整除的元素个数。\n示例：输入 [6, 7, 12]，输出 2。"),
    (5, "Meeting controls"),
    (12, "AI Coding: Rain log\nUse an AI assistant to build a rainfall calendar from TSV records.\nOutput: a weekly chart.\nRequirements: include a test for missing days."),
]
with patch("interview_atlas.sources._seconds", return_value=21), \
     patch("interview_atlas.screen_ocr.scan", return_value=iter(frames)) as scan:
    result = main(sys.argv[1:])
    assert scan.call_count == (0 if "--reuse" in sys.argv else 1)
    sys.exit(result)
`;
const build = (name, ...args) => execFileSync(process.env.PYTHON || "python",
  ["-c", driver, "build", file("input"), "--screen-only", "-o", file(name), ...args],
  { encoding: "utf8" });

async function check() {
  fs.mkdirSync(file("input"));
  fs.writeFileSync(video, "Synthetic recording stub");
  fs.writeFileSync(file("input", "Share #1.srt"), "1\n00:00:00,000 --> 00:00:02,000\nScreen ready.\n");
  assert.match(build("first"), /1 session, 2 cards/);
  const browser = await chromium.launch({
    executablePath: process.env.ATLAS_BROWSER || undefined, headless: true,
    args: ["--disable-background-networking", "--disable-sync", "--mute-audio"]
  });
  try {
    const page = await browser.newPage({ acceptDownloads: true, offline: true, locale: "en-US" });
    const errors = [];
    page.on("request", r => { if (!r.url().startsWith("file:")) errors.push(r.url()); });
    page.on("pageerror", e => errors.push(e.message));
    page.setDefaultTimeout(6000);
    const open = folder => page.goto(pathToFileURL(file(folder, "index.html")).href + "#bankA");
    const session = () => page.locator("#atlas").evaluate(n => JSON.parse(n.textContent).sessions[0]);
    const click = (name, area = "body") =>
      page.locator(area).getByRole("button", { name, exact: true }).first().click();
    const tag = page.getByRole("combobox", { name: "Tag", exact: true });
    const question = page.locator(".sheet .question");
    const screen = page.locator(".sheet .editTools a[href*='#t=']");
    const count = n => page.waitForFunction(n =>
      document.querySelector("#directoryTitle .quantity")?.textContent === String(n), n);
    await open("first");
    await count(2);
    const first = await session();
    assert.equal(first.audio, null);
    assert.equal(first.screen.seen.length, 2);
    assert.equal(first.segments.at(-1).end, 2);
    await tag.selectOption(algorithm);
    await count(1);
    assert.match(await question.textContent(), /六整除/);
    assert.equal(await screen.getAttribute("href"), source + "#t=0");
    await tag.selectOption(ai);
    assert.match(await question.textContent(), /rainfall calendar/);
    assert.equal(await screen.getAttribute("href"), source + "#t=12");
    await tag.selectOption("");
    await count(2);
    await page.fill("#search", "missing days");
    await count(1);
    assert.match(await question.textContent(), /weekly chart/);
    await click("Practice question", "#content");
    assert.match(await page.locator(".quiz .question").textContent(), /rainfall calendar/);
    assert.equal(await page.locator(".quiz .answer").count(), 0);
    await click("Reveal answer");
    assert.match(await page.locator(".quiz .answer").textContent(), /No answer inferred/);
    await click("Back to question bank");
    await click("Edit card", ".sheet");
    const field = key => page.locator("#field-" + key);
    assert.equal(await field("t").getAttribute("max"), "21");
    await field("t").fill("15.5");
    const corrected = "Build a rainfall calendar with an AI assistant.\nInclude a weekly chart.";
    const answer = "I checked leap years and missing rows.";
    await field("q").fill(corrected);
    await field("a").fill(answer);
    await field("mastery").selectOption("practice");
    await click("Apply changes", "#editor");
    assert.equal(await screen.getAttribute("href"), source + "#t=15.5");
    await click("Export");
    const [download] = await Promise.all([
      page.waitForEvent("download"), click("Export edits JSON", "#export")
    ]);
    await download.saveAs(file("edits.json"));
    assert.equal(await download.failure(), null);
    const { reviews } = JSON.parse(fs.readFileSync(file("edits.json"), "utf8"));
    assert.equal(reviews.length, 1);
    const edit = reviews[0];
    assert.deepEqual(edit.screen, first.screen);
    assert.deepEqual(edit.cards.map(c => c.screenKind), ["algorithm", "ai-coding"]);
    assert.equal(edit.cards[1].q, corrected);
    assert.equal(edit.cards[1].a, answer);
    assert.equal(edit.cards[1].t, 15.5);
    assert.equal(edit.cards[1].mastery, "practice");
    assert.match(build("second", "--reuse", file("first"), "--edits", file("edits.json")),
      /1 session, 2 cards/);
    await open("second");
    await count(2);
    const second = await session();
    assert.deepEqual(second.screen, first.screen);
    assert.deepEqual(second.cards.map(c => c.tag), [algorithm, ai]);
    assert.deepEqual(second.cards.map(({ tag, ...card }) => card), edit.cards);
    await tag.selectOption(ai);
    await count(1);
    await page.setViewportSize({ width: 360, height: 740 });
    assert.equal(await question.textContent(), corrected);
    assert.equal(await page.locator(".sheet .answer").textContent(), answer);
    assert.equal(await screen.getAttribute("href"), source + "#t=15.5");
    assert(await screen.isVisible());
    assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    console.log("Offline screen cards, filters, practice, video links and edited rebuild passed.");
  } finally {
    await browser.close();
  }
}

check().catch(error => { console.error(error); process.exitCode = 1; });
