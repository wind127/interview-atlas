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
cedar.legacyId = "01";
cedar.reviewText = "# Cedar original";
cedar.date = "2026-10-01";
cedar.cards = [
  card("projects", "Migration", "C++", "Which files changed?", "The manifest."),
  card("coding", "Indexing", "Shared", "Which tree?", "A trie."),
  card("coding", "Testing", "Shared", "What did you test?", "The parser.")
];
cedar.cards.forEach((c, i) => { c.t = 66 + i; });
cedar.cards[0].note = "Measure rollout.";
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
    const activeMode = () => page.locator('#rail a[aria-current="page"]').getAttribute("data-mode");
    const button = name => page.getByRole("button", { name, exact: true }).first();
    const link = name => page.getByRole("link", { name, exact: true }).first();
    const input = name => page.getByRole("combobox", { name, exact: true });
    const query = async value => { await page.fill("#search", value); await page.press("#search", "Enter"); };
    const pressed = async label => assert.equal(await button(label).getAttribute("aria-pressed"), "true");
    const count = async n => assert.equal(await page.innerText(".matchCount"), "Matching sessions · " + n);
    const cards = page.locator(".questionList details");
    const open = page.locator(".questionList details[open]");
    // A committed IME candidate can have its last input while composing.
    // Chromium sends compositionend after it, without a subsequent keystroke.
    const ime = await page.context().newCDPSession(page);
    const localized = structuredClone(payload);
    localized.sessions[0].cards[0].q = "栽树的季节";
    const imePath = path.join(output, "ime.html");
    fs.writeFileSync(imePath, html.replace(original, () => JSON.stringify(localized)));
    for (const route of ["home","bank"]) {
      await page.goto(pathToFileURL(imePath).href+"#"+route);
      await page.locator(route==="home"?".quickSearch input":"#search").first().focus();
      await ime.send("Input.imeSetComposition", {text:"za",selectionStart:2,selectionEnd:2});
      await page.waitForTimeout(220);
      assert.equal(await activeMode(),route);
      await ime.send("Input.insertText",{text:"栽树"});
      await page.waitForFunction(()=>document.querySelector("#content .question")?.textContent.includes("栽树"));
      assert.equal(await activeMode(),"bank");
      assert.equal(await page.locator("#choices .choice").count(),1);
    }
    await ime.detach();
    // Cross both page boundaries and keep the legacy first batch open.
    const large = structuredClone(payload);
    large.legacy = null;
    large.sessions[0].cards = Array.from({ length: 42 }, (_, i) => ({
      ...cedar.cards[0], q: "Prompt " + i, a: "Response " + i, t: 60 + i
    }));
    large.sessions[0].segments = Array.from({ length: 80 }, (_, i) => ({
      text: "Segment " + i, start: i, end: i + 1
    }));
    const extra = path.join(output, "batches.html");
    fs.writeFileSync(extra, html.replace(original, () => JSON.stringify(large)));
    await page.goto(pathToFileURL(extra).href + "#bank");
    await button("Read multiple").click();
    assert.equal(await cards.count(), 44);
    assert.equal(await open.count(), 40);
    assert.equal(await open.last().locator(".answer").innerText(), "Response 39");
    assert.equal(await cards.nth(41).locator("summary time").innerText(), "01:41");
    const sourceAt33 = cards.nth(32).locator(".keyline .readLink").first();
    const paperOffset = () => page.locator("#paper").evaluate(n => n.scrollTop);
    await sourceAt33.scrollIntoViewIfNeeded();
    const beforeBack = await paperOffset();
    assert(beforeBack > 1000);
    await sourceAt33.click();
    await page.waitForSelector(".reviewDirectory");
    await page.goBack();
    await sourceAt33.waitFor();
    assert.equal(await open.count(), 40);
    assert(Math.abs(await paperOffset() - beforeBack) < 2, "Back restores the exact reading position");
    await button("Expand all").click();
    assert.equal(await open.count(), 44);
    assert.equal(await open.last().locator(".answer").innerText(), "The input.");
    await button("Collapse all").click();
    assert.equal(await open.count(), 0);
    await button("Transcript lines · 83").click();
    const captured = [];
    for (const n of [40, 40, 3]) {
      if (captured.length) await button("Next page").click();
      const batch = await page.locator("#content .segment span").allInnerTexts();
      assert.equal(batch.length, n);
      captured.push(...batch);
    }
    assert.deepEqual(captured, large.sessions.flatMap(s => s.segments.map(l => l.text)));
    await page.setViewportSize({ width: 320, height: 610 });
    await nav("home");
    await page.fill(".quickSearch input", "Pine");
    await page.locator("#search").waitFor();
    await page.keyboard.type(" Which");
    await page.keyboard.press("Enter");
    await pressed("Cards · 1");
    assert.equal(await page.innerText("#content .question"), "Which checks?");
    assert(await page.evaluate(() => document.body.scrollWidth <= 320));
    await button("Browse").click();
    await page.click("#clear");
    await page.locator(".quickSearch input").waitFor();
    assert.equal(await activeMode(), "home");
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(pathToFileURL(file).href+"#bank");
    await page.click("#translate");
    assert.deepEqual(await page.locator(".bankCategories .outline").allInnerTexts(),
      ["Fundamentals · 1", "Projects · 1", "Coding · 3", "Scenarios · 0", "Behavioral · 0"]);
    assert.equal(await page.getByRole("region", { name: "Reading area" }).count(), 1);
    assert.equal(await page.getAttribute("#search", "aria-describedby"), "searchHint");
    assert.match(await page.innerText("#searchHint"), /spaces/);
    const live = page.locator("#searchStatus");
    assert.equal(await live.getAttribute("role"), "status");
    assert.equal(await live.getAttribute("aria-live"), "polite");
    await link("Fundamentals · 1").click();
    assert.equal(new URL(page.url()).hash, "#bankK");
    await pressed("Keep filters");
    await query("项目深挖");
    await pressed("Search all");
    await pressed("Cards · 1");
    assert.equal(await page.innerText(".question"), "Which files changed?");
    assert.equal(await input("Category").inputValue(), "fundamentals");
    assert.match(await page.innerText(".categoryDescription"), /Projects/);
    await button("Keep filters").click();
    await pressed("Cards · 0");
    await button("Search all").click();
    await pressed("Cards · 1");
    await page.click("#clear");
    await pressed("Keep filters");
    assert.equal(await page.innerText(".question"), "Which checks?");
    await query("manifest");
    await pressed("Search all");
    await pressed("Cards · 1");
    await button("Keep filters").click();
    await pressed("Cards · 0");
    await button("Search all").click();
    await pressed("Cards · 1");
    await link("Original review").click();
    assert.match(await page.innerText("#reader .modalBody"), /Cedar original/);
    await page.keyboard.press("Escape");
    await page.locator("#reader").waitFor({state:"hidden"});
    await page.click("#clear");
    await input("Topics").selectOption("Testing");
    await button("Read multiple").click();
    await query("the manifest");
    await pressed("Search all");
    await pressed("Read multiple");
    assert.equal(await cards.count(), 1);
    assert.equal(await cards.first().locator(".answer").innerText(), "The manifest.");
    await cards.first().locator(".keyline .readLink").first().click();
    await page.waitForSelector(".reviewDirectory");
    await page.goBack();
    await pressed("Read multiple");
    await pressed("Search all");
    assert.equal(await page.inputValue("#search"), "the manifest");
    await button("Cards · 1").click();
    await button("Keep filters").click();
    await query("which files");
    await pressed("Keep filters");
    await pressed("Cards · 0");
    await page.click("#clear");
    assert.equal(await input("Topics").inputValue(), "Testing");
    assert.equal(await input("Category").inputValue(), "fundamentals");
    await pressed("Cards · 1");
    await query("manifest");
    await input("Category").selectOption("coding");
    await pressed("Keep filters");
    await pressed("Cards · 0");
    await page.click("#clear");
    await input("Category").selectOption("fundamentals");
    await input("Self-rating").selectOption("unknown");
    await query("manifest");
    await pressed("Keep filters");
    await pressed("Cards · 0");
    await page.click("#reset");
    for (const keyword of ["2026-10-01", "Cedar", "manifest", "rollout", "C++", "Migration", "Which tree?"]) {
      await query(keyword);
      await pressed("Cards · " + (["2026-10-01", "Cedar"].includes(keyword) ? 3 : keyword === "C++" ? 2 : 1));
    }
    await query("Which");
    assert.match(await live.innerText(), /3 questions.*Transcript lines · 2.*2 sessions/);
    await page.click(".sheet .keyline .readLink");
    assert.equal(await page.inputValue("#search"), "Which");
    await page.goBack();
    await pressed("Cards · 3");
    assert.equal(await page.inputValue("#search"), "Which");
    assert(!/Which|Cedar/.test(page.url()+await page.title()));
    for (const mode of ["home", "videos", "audio", "transcripts", "reports", "overview", "manage"]) {
      await nav(mode);
      assert.equal(await page.getAttribute(".quickSearch input", "aria-describedby"), "searchHint");
      await page.fill(".quickSearch input", "Pine Whi");
      await page.locator("#content .question").waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.id), "search");
      await page.keyboard.type("ch");
      assert.equal(await page.inputValue("#search"), "Pine Which");
      await page.click("#clear");
      assert.equal(await activeMode(), mode);
      await page.fill(".quickSearch input", "Pine Which");
      if (mode === "reports") await page.click(".quickSearch button");
      else await page.press(".quickSearch input", "Enter");
      await pressed("Cards · 1");
      assert.equal(await page.innerText(".question"), "Which checks?");
      await count(1);
      if (mode === "videos") {
        await page.goBack();
        await page.locator(".quickSearch input").waitFor();
        await page.goForward();
        await pressed("Cards · 1");
        assert.equal(await page.inputValue("#search"), "Pine Which");
        assert(!/Pine|Which/i.test(page.url() + await page.title() + await page.evaluate(() => JSON.stringify(history.state))));
      }
      if (mode !== "manage") {
        await page.fill("#search", "");
        await page.waitForSelector(".quickSearch input");
        assert.equal(await activeMode(), mode);
      }
    }

    await query("");
    assert.equal(await activeMode(), "manage");
    await nav("bank");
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
    await page.click("#reset");
    await pressed("Transcript lines · 6");
    assert.equal(await page.locator("#content .segment").count(), 6);
    await input("Session scope").selectOption(cedar.id);
    await input("Tag").selectOption("Shared");
    await pressed("Transcript lines · 3");
    await input("Tag").selectOption("");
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
    await query("");
    assert.deepEqual(await page.locator("#content .sheet .cardTag").allInnerTexts(), ["C++", "Shared", "Shared"]);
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
    await link("Session review").click();
    assert.equal(await page.inputValue("#search"), "Which");

    await nav("bank");
    await query("");
    await button("Read multiple").click();
    assert.equal(await cards.count(), 5);
    assert.equal(await open.count(), 5);
    await open.first().getByRole("link", { name: "Original review" }).click();
    assert.match(await page.innerText("#reader .modalBody"), /Cedar original/);
    await page.keyboard.press("Escape");
    await page.locator("#reader").waitFor({state:"hidden"});
    await query("Spoken");
    await pressed("Transcript lines · 2");
    assert.equal(await page.locator("#content .segment").count(), 2);
    await query("Which");
    await pressed("Read multiple");
    assert.equal(await open.count(), 3);
    await query("Spoken");
    await button("Read multiple").click();
    await pressed("Read multiple");
    assert.equal(await page.locator("#content .segment").count(), 0);
    await query("");
    await pressed("Read multiple");
    assert.equal(await open.first().locator(".coach p").innerText(), "Measure rollout.");
    await button("Collapse all").click();
    assert.equal(await open.count(), 0);
    assert.equal(await cards.first().locator("summary time").innerText(), "01:06");
    await button("Expand all").click();
    assert.equal(await open.count(), 5);
    await button("Collapse all").click();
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
