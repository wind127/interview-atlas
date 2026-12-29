// Exercise both reader formats with a synthetic archive spanning the July boundary.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-stages-"));
const input = path.join(work, "input"), archive = path.join(work, "archive");
const master = path.join(archive, "data", "library.js");
const entry = dir => pathToFileURL(path.join(dir, "index.html")).href;
const cli = (...args) => execFileSync(process.env.PYTHON || "python", ["-m", "interview_atlas", ...args]);
const fixtures = [
  ["2024-06-30", "Aster", "projects"],
  ["2024-07-01", "Birch", "projects"],
  ["2024-12-31", "Cedar", "coding"],
  ["2025-01-01", "Dahlia", "coding"],
  ["", "Elm", "scenarios"]
];
fs.mkdirSync(input);
for (const [date, name, category] of fixtures) {
  const stem = path.join(input, date ? date + "-" + name : name);
  fs.writeFileSync(stem + ".txt", "Transcript marker " + name);
  const card = { t: 0, q: "Explain " + name, a: "Shared answer", topic: "Gardens", category };
  fs.writeFileSync(stem + ".review.json", JSON.stringify({ name, cards: [card] }));
}
cli("build", input, "-o", archive, "--offline", "--library");
const before = fs.readFileSync(master);
cli("upgrade", archive);
assert.deepEqual(fs.readFileSync(master), before);

async function check() {
  const browser = await chromium.launch({ executablePath: process.env.ATLAS_BROWSER || undefined,
    headless: true, args: ["--disable-background-networking", "--disable-sync", "--mute-audio"] });
  try {
    // UTC midnight falls on the previous local date in this time zone.
    const page = await browser.newPage({ offline: true, timezoneId: "America/Los_Angeles" });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
    page.setDefaultTimeout(7000);
    const url = entry(archive);
    const select = name => page.getByRole("combobox", { name, exact: true });
    const nav = mode => page.locator('#rail [data-mode="' + mode + '"]').click();
    const stage = key => page.locator('.phaseBar button[data-phase="' + key + '"]');
    const current = key => page.locator('.phaseBar [data-phase="' + key + '"][aria-pressed=true]').waitFor();
    const rows = () => page.locator("#content .sourceRow:not(.headers) > a:first-child").allTextContents();
    const questions = () => page.locator("#choices .choice strong").allTextContents();
    const query = async value => {
      await page.fill("#search", value);
      await page.press("#search", "Enter");
    };
    const sessions = () => page.locator("#atlas").evaluate(n => JSON.parse(n.textContent).sessions);

    await page.goto(url);
    await current("");
    const original = await sessions();
    assert.deepEqual(original.map(s => s.date), fixtures.map(([d]) => d));
    await stage("intern").click();
    assert.deepEqual(await rows(), ["Aster", "Dahlia"]);
    await stage("fall").click();
    assert.deepEqual(await rows(), ["Birch", "Cedar"]);
    await stage("unknown").click();
    assert.deepEqual(await rows(), ["Elm"]);
    await page.goBack();
    await current("fall");
    await page.goForward();
    await current("unknown");
    await page.reload();
    await current("unknown");
    assert.deepEqual(await rows(), ["Elm"]);

    await stage("fall").click();
    for (const mode of ["videos", "audio", "transcripts"]) {
      await nav(mode);
      assert.deepEqual(await rows(), ["Birch", "Cedar"]);
    }
    // Static reports remain archive-wide. Returning to the question bank restores the stage.
    await nav("reports");
    assert.equal(await page.locator(".phaseBar").count(), 0);
    assert.match(await page.locator('#rail [data-mode="bank"]').getAttribute("href"), /[?&]phase=fall/);
    await nav("topics");
    assert.deepEqual(await page.locator(".pair .question").allTextContents(), ["Explain Birch", "Explain Cedar"]);
    await page.getByRole("button", { name: "Practice topic" }).click();
    assert.equal(await page.locator(".quiz .question").innerText(), "Explain Birch");
    await stage("intern").click();
    assert.deepEqual(await questions(), ["Explain Aster", "Explain Dahlia"]);
    await stage("fall").click();
    await nav("bank");
    await current("fall");
    assert.deepEqual(await questions(), ["Explain Birch", "Explain Cedar"]);
    const scope = select("Session scope");
    assert.deepEqual(await scope.locator("option").evaluateAll(opts => opts.map(o => o.value)),
      ["", original[1].id, original[2].id]);
    await select("Category").selectOption("projects");
    await query("shared answer");
    assert.deepEqual(await questions(), ["Explain Birch"]);
    await page.locator("#searchArea button").last().click();
    assert.deepEqual(await questions(), ["Explain Birch", "Explain Cedar"]);
    await query("transcript marker");
    assert.deepEqual(await page.locator("#content .segment span").allTextContents(),
      ["Transcript marker Birch", "Transcript marker Cedar"]);
    await page.click("#reset");
    await page.locator("#content .resultTabs button").first().click();
    await scope.selectOption(original[1].id);
    await stage("intern").click();
    assert.equal(await scope.inputValue(), "");
    assert.deepEqual(await questions(), ["Explain Aster", "Explain Dahlia"]);
    await page.goBack();
    await current("fall");
    assert.equal(await scope.inputValue(), original[1].id);
    await page.reload();
    await current("fall");
    assert.equal(await scope.inputValue(), original[1].id);

    // A filter changes the visible cards, never the set of edits in an export.
    await nav("sessions");
    for (const [phase, name] of [["intern", "Aster"], ["fall", "Birch"]]) {
      await stage(phase).click();
      await page.locator("#choices .choice").filter({ hasText: name }).click();
      await page.getByRole("button", { name: "Edit summary" }).click();
      await page.fill("#field-summary", "Revision " + name);
      await page.locator("#editor button[type=submit]").click();
    }
    await page.locator("#saveState button").click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.locator("#export").getByRole("button", { name: "Export edits JSON" }).click()
    ]);
    const edits = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
    assert.deepEqual(edits.reviews.map(r => r.summary).sort(), ["Revision Aster", "Revision Birch"]);
    await page.keyboard.press("Escape");
    assert.deepEqual(fs.readFileSync(master), before);

    // A stale session bookmark must not expose results from the other stage.
    await page.goto(url + "#bank?phase=fall&scope=" + original[0].id);
    await current("fall");
    assert.equal(await scope.inputValue(), "");
    assert.deepEqual(await questions(), ["Explain Birch", "Explain Cedar"]);
    await page.goto(url + "#bank?phase=fall");
    await page.reload();
    await current("fall");
    assert.deepEqual(await questions(), ["Explain Birch", "Explain Cedar"]);
    await page.setViewportSize({ width: 375, height: 760 });
    await page.click("#translate");
    await stage("intern").click();
    assert.match(await stage("intern").innerText(), /实习/);
    assert.match(await stage("fall").innerText(), /秋招/);
    assert(await page.evaluate(() => ["body", "#paper", "#content"].every(selector => {
      const node = document.querySelector(selector);
      return node.scrollWidth <= node.clientWidth + 1;
    })));

    // A one-stage, embedded archive must upgrade without changing the roster.
    const single = path.join(work, "single"), previous = path.join(work, "previous");
    fs.mkdirSync(single);
    fs.writeFileSync(path.join(single, "2024-06-30.txt"), "Q: Ready?\nA: Yes.");
    cli("build", single, "-o", previous, "--offline");
    await page.goto(entry(previous));
    const prior = await sessions();
    assert.equal(await stage("unknown").count(), 0);
    const malformed = path.join(previous, "invalid-date.html");
    const html = fs.readFileSync(path.join(previous, "index.html"), "utf8");
    fs.writeFileSync(malformed, html.replaceAll("2024-06-30", "2024-02-31"));
    await page.goto(pathToFileURL(malformed).href);
    await stage("unknown").click();
    assert.equal((await rows()).length, 1, "An impossible calendar date should not roll over to March");
    await page.goto(entry(previous));
    cli("upgrade", previous);
    await page.reload();
    await current("");
    assert.deepEqual(await sessions(), prior);
    await stage("fall").click();
    assert.equal(await page.locator("#content .noResults").count(), 1);
    assert.deepEqual(await rows(), []);
    await stage("").click();
    assert.equal((await rows()).length, 1);
    assert.deepEqual(errors, []);
    console.log("Recruiting stages, offline library, edit exports and upgrades passed.");
  } finally {
    await browser.close();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
