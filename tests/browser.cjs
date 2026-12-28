// End-to-end test with synthetic transcripts and a real browser download.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-browser-"));
const input = path.join(work, "transcripts");
const archive = name => path.join(work, name);
const file = name => pathToFileURL(archive(name)).href;
const build = (name, ...args) => execFileSync(process.env.PYTHON || "python",
  ["-m", "interview_atlas", "build", input, "-o", archive(name), ...args], { encoding: "utf8" });

async function check() {
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, "one.txt"),
    "[00:01–00:03] What did you measure?\n[00:03–00:15] I measured latency.");
  fs.writeFileSync(path.join(input, "two.txt"), "One other observation.");
  assert.match(build("first"), /2 sessions, 1 card/);
  const browser = await chromium.launch({
    executablePath: process.env.ATLAS_BROWSER || undefined, headless: true,
    args: ["--disable-background-networking", "--disable-sync", "--mute-audio"]
  });
  try {
    const page = await browser.newPage({ acceptDownloads: true });
    const errors = [];
    page.on("request", request => {
      if (!request.url().startsWith("file:")) errors.push(request.url());
    });
    page.on("pageerror", error => errors.push(error.message));
    await page.route(/^https?:/, route => route.abort());
    page.setDefaultTimeout(7000);
    const click = (name, scope = "body") =>
      page.locator(scope).getByRole("button", { name, exact: true }).first().click();
    const field = name => page.locator("#field-" + name);
    const save = () => click("Apply changes", "#editor");
    const download = async (name, dest) => {
      const [d] = await Promise.all([page.waitForEvent("download"), click(name, "#export")]);
      await d.saveAs(archive(dest));
      assert.equal(await d.failure(), null);
    };
    const data = () => page.locator("#atlas").evaluate(n => JSON.parse(n.textContent).sessions);
    const prompt = "What changed?";
    const answer = "Median dropped. </script><img src=x> & 40%";
    await page.goto(file("first/index.html"));
    const original = await data();
    assert.equal(await page.locator(".reportTile").count(), 4);
    assert.equal(await page.locator(".ratings button").count(), 3);
    await page.locator(".reportTile").first().click();
    assert(await page.locator("#reader").isVisible());
    await page.keyboard.press("Escape");
    await page.locator('#rail [data-mode="topics"]').click();
    await click("Edit card");
    await field("t").fill("99");
    await save();
    assert(await page.locator("#editor").isVisible());
    await field("t").fill("1.5");
    await field("q").fill(prompt);
    await field("a").fill(answer);
    await field("topic").fill("Measured latency");
    await field("category").selectOption("projects");
    await field("mastery").selectOption("practice");
    await field("note").fill("Compare p95");
    await save();
    assert.equal(await page.locator("h1").innerText(), "Measured latency");
    await click("Practice topic");
    await page.fill(".quiz textarea", "Private practice draft");
    await click("Reveal answer");
    assert.match(await page.locator(".quiz .answer").innerText(), /Median dropped/);
    await page.locator('#rail a[data-mode="sessions"]').click();
    await click("Edit summary");
    await field("summary").fill("Verified by replay");
    await save();
    await page.locator("#choices .choice").last().click();
    await click("Add card");
    await field("q").fill("What else?");
    await field("a").fill("One observation.");
    await field("topic").fill("Measured latency");
    await save();
    await click("Edit card");
    await click("Delete card", "#editor");
    await click("Cancel", "#confirm");
    await click("Delete card", "#editor");
    await click("Delete card", "#confirm");
    assert(!await page.locator("#editor").isVisible(), "Deleting a card must close the editor");
    await click("Export");
    await download("Download edited HTML", "copy.html");
    await download("Export edits JSON", "edits.json");
    assert(!fs.readFileSync(archive("copy.html"), "utf8").includes("Private practice draft"));
    const changes = JSON.parse(fs.readFileSync(archive("edits.json"), "utf8"));
    assert.equal(changes.reviews.length, 2);
    assert.equal(changes.reviews[0].cards[0].mastery, "practice");
    assert.deepEqual(changes.reviews[1].cards, []);
    await page.goto(file("copy.html"));
    assert.equal(await page.locator("img").count(), 0);
    const reopened = await data();
    assert.equal(reopened[0].cards[0].a, answer);
    assert.deepEqual(reopened[0].segments, original[0].segments);
    assert.equal(reopened[0].summary, "Verified by replay");
    fs.writeFileSync(path.join(input, "three.txt"), "Q: Why?\nA: For clarity.");
    const result = build("second", "--reuse", archive("first"), "--edits", archive("edits.json"));
    assert.match(result, /3 sessions, 2 cards/);
    await page.goto(file("second/index.html"));
    const rebuilt = await data();
    for (const edit of changes.reviews) {
      const session = rebuilt.find(s => s.id === edit.id);
      assert.deepEqual(session.cards, edit.cards);
      assert.equal(session.summary, edit.summary);
    }
    const bank = fs.readFileSync(archive("second/05-question-bank/projects.md"), "utf8");
    assert(bank.includes("Compare p95") && !bank.includes("<img"));
    await page.setViewportSize({ width: 360, height: 740 });
    await page.click("#translate");
    await page.locator('#rail [data-mode="topics"]').click();
    await click("编辑卡片");
    assert(await page.locator("#editor").isVisible());
    assert(await page.evaluate(() => document.body.scrollWidth <= 360));
    assert.deepEqual(errors, []);
    console.log("Offline editor, review downloads and incremental rebuild passed.");
  } finally {
    await browser.close();
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
