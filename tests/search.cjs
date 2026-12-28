// Synthetic, offline interactions across search, card filters and reading views.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const work = fs.mkdtempSync(path.join(process.env.ATLAS_SEARCH_WORK || os.tmpdir(), "atlas-search-"));
const input = path.join(work, "input"), output = path.join(work, "output");
fs.mkdirSync(input);
for (const name of ["Cedar", "Pine"]) {
  fs.writeFileSync(path.join(input, name + ".txt"), "Q: What changed?\nA: " + name);
}
execFileSync(process.env.PYTHON || "python", ["-m", "interview_atlas", "build", input, "-o", output, "--offline"]);
const file = path.join(output, "index.html"), html = fs.readFileSync(file, "utf8");
const original = html.match(/<script type="application\/json" id="atlas">([\s\S]*?)<\/script>/)[1];
const payload = JSON.parse(original);
const [cedar, pine] = payload.sessions;
const card = (category, topic, tag, q, a) => ({ category, topic, tag, q, a, t: 0 });
cedar.name = "Cedar";
cedar.cards = [
  card("projects", "Migration", "C++", "Which files changed?", "The manifest."),
  card("coding", "Indexing", "Shared", "Which tree?", "A trie."),
  card("coding", "Testing", "Shared", "What did you test?", "The parser.")
];
pine.name = "Pine";
pine.cards = [
  card("fundamentals", "Testing", "Shared", "Which checks?", "Two checks."),
  card("coding", "Parsing", "C++", "What did you parse?", "The input.")
];
for (const s of payload.sessions) {
  s.segments = ["Which issue?", "Spoken only", "What else?"].map(text => ({ text, start: 0, end: 0 }));
}
payload.legacy = { categoryDescriptions: { coding: "原有说明 <em>保持纯文本</em>" } };
fs.writeFileSync(file, html.replace(original, () => JSON.stringify(payload)));

async function check() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.ATLAS_BROWSER || undefined,
    args: ["--disable-background-networking", "--disable-sync", "--mute-audio"] });
  try {
    const page = await browser.newPage({ offline: true, acceptDownloads: true });
    page.setDefaultTimeout(4500);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", req => { if (!req.url().startsWith("file:")) errors.push(req.url()); });
    await page.route(/^https?:/, r => r.abort());
    const nav = mode => page.click('#rail [data-mode="' + mode + '"]');
    const button = name => page.getByRole("button", { name, exact: true }).first();
    const input = name => page.getByRole("combobox", { name, exact: true });
    const query = async value => { await page.fill("#search", value); await page.press("#search", "Enter"); };
    const pressed = async label => assert.equal(await button(label).getAttribute("aria-pressed"), "true");
    const count = async n => assert.equal(await page.innerText(".matchCount"), "Matching sessions · " + n);
    const cards = page.locator(".questionList details");
    const open = page.locator(".questionList details[open]");
    await page.goto(pathToFileURL(file).href+"#bank");
    await page.click("#translate");
    await query("Which");
    await page.click(".sheet .keyline .readLink");
    assert.equal(await page.inputValue("#search"), "Which");
    await page.goBack();
    await pressed("Cards · 3");
    assert.equal(await page.inputValue("#search"), "Which");
    assert(!/Which|Cedar/.test(page.url()+await page.title()));
    for (const mode of ["home", "videos", "audio", "transcripts", "reports", "overview", "manage"]) {
      await nav(mode);
      await page.fill(".quickSearch input", "Pine Which");
      if (mode === "reports") await page.click(".quickSearch button");
      else await page.press(".quickSearch input", "Enter");
      await pressed("Cards · 1");
      assert.equal(await page.innerText(".question"), "Which checks?");
      await count(1);
    }

    await query("");
    await input("Topics").selectOption("Migration");
    await input("Category").selectOption("coding");
    assert.equal(await input("Topics").inputValue(), "");
    assert.deepEqual(await input("Topics").locator("option").allTextContents(),
      ["All topics", "Indexing", "Testing", "Parsing"]);
    await pressed("Cards · 3");
    await count(2);
    assert.match(await page.innerText(".categoryDescription"), /原有说明 <em>保持纯文本<\/em>/);
    assert.equal(await page.locator(".categoryDescription em").count(), 0);
    await input("Topics").selectOption("Testing");
    await input("Category").selectOption("fundamentals");
    assert.equal(await input("Topics").inputValue(), "Testing");
    assert.match(await page.innerText(".categoryDescription"), /core concepts/);
    await page.click("#translate");
    assert.match(await page.innerText(".categoryDescription"), /核心概念/);
    await page.click("#translate");
    await input("Category").selectOption("behavioral");
    await pressed("Cards · 0");
    assert.equal(await page.locator("#content .segment").count(), 0);

    await page.click("#reset");
    await input("Session scope").selectOption(cedar.id);
    await input("Tag").selectOption("Shared");
    await input("Session scope").selectOption(pine.id);
    assert.equal(await input("Tag").inputValue(), "");
    await pressed("Cards · 2");
    await button("Transcript lines · 3").click();
    await input("Session scope").selectOption(cedar.id);
    await pressed("Transcript lines · 3");
    await query("Which");
    await pressed("Transcript lines · 1");
    await query("C++");
    await pressed("Transcript lines · 0");
    await count(0);
    await button("Cards · 1").click();
    assert.equal(await page.innerText(".cardTag mark"), "C++");
    assert.equal(await page.innerText("#choices .choice small mark"), "C++");
    await page.click(".sheet .keyline .readLink");
    assert.equal(await page.inputValue("#search"), "C++");
    assert.equal(await page.innerText("h1"), "Cedar");
    assert.equal(await page.innerText("#content .sheet .cardTag mark"), "C++");
    await nav("bank");
    for(const section of ["sessions", "topics", "practice"]){
      await nav(section);
      await query("Spoken");
      await page.locator("#content .sectionHead .readLink").first().click();
      assert.equal(await page.inputValue("#search"), "Spoken");
      assert.equal(await page.innerText("#content .segment mark"), "Spoken");
    }
    await nav("bank");
    await query("Spoken");
    await pressed("Transcript lines · 2");
    await count(2);
    await query("Which");
    await pressed("Cards · 3");
    await button("Session review").click();
    assert.equal(await page.inputValue("#search"), "Which");

    await nav("bank");
    await query("");
    await button("Read multiple").click();
    assert.equal(await cards.count(), 5);
    assert.equal(await open.count(), 0);
    await cards.nth(0).locator("summary").click();
    await cards.nth(1).locator("summary").click();
    assert.equal(await open.count(), 2);
    await open.nth(1).locator(".answer").waitFor();
    assert.deepEqual(await open.locator(".answer").allInnerTexts(), ["The manifest.", "A trie."]);
    await open.nth(1).getByRole("button", { name: "Practice question" }).click();
    assert.equal(await page.locator(".answer").count(), 0);
    await page.fill(".quiz textarea", "A private practice draft.");
    await button("Reveal answer").click();
    assert.equal(await page.innerText(".answer"), "A trie.");
    await button("Back to question bank").click();
    await pressed("Read multiple");
    assert.equal(await open.count(), 2);
    await open.first().getByRole("button", { name: "Edit card" }).click();
    await page.fill("#field-a", "Updated manifest.");
    await button("Apply changes").click();
    assert.equal(await open.first().locator(".answer").innerText(), "Updated manifest.");
    assert.equal(await open.count(), 2);
    const download = page.waitForEvent("download");
    await button("Download Markdown").click();
    const md = fs.readFileSync(await (await download).path(), "utf8");
    assert.match(md, /Updated manifest/);
    assert.doesNotMatch(md, /private practice draft/);
    await page.locator("#choices .choice").nth(4).click();
    assert.equal(await open.count(), 3);
    assert.equal(await open.last().locator(".answer").innerText(), "The input.");
    await button("Cards · 5").click();
    assert.equal(await page.innerText(".question"), "What did you parse?");
    await page.setViewportSize({ width: 360, height: 740 });
    await button("Read multiple").click();
    assert(await page.evaluate(() => document.body.scrollWidth <= 360));
    assert.deepEqual(errors, []);
    console.log("Offline search, scoped filters, direct entry and multi-card reading passed.");
  } finally { await browser.close(); }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
