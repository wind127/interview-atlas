// No personal archive is needed. The migrated fixture includes only invented data.
const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {pathToFileURL, fileURLToPath} = require("node:url");
const {chromium} = require("playwright");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-parity-"));
const python = process.env.PYTHON || "python";
const pageURL = name => pathToFileURL(path.join(root, name)).href;
const archive = pageURL("out/index.html");
const errors = [];

async function download(page, selector) {
  const [item] = await Promise.all([page.waitForEvent("download"), page.locator(selector).click()]);
  return fs.readFileSync(await item.path(), "utf8");
}

async function testLibrary(context) {
  const page = await context.newPage();
  await page.goto(archive + "#home");
  assert.deepEqual((await page.locator("#rail .navIndex:visible").allTextContents()).sort(),
    ["01", "02", "03", "04", "05", "06"]);
  assert.match(await page.innerText("#rail .railDates"), /2025-01/);
  assert.equal(await page.getAttribute(".scaleToggle", "aria-pressed"), "true");
  await page.click(".scaleToggle");
  assert.equal(await page.getAttribute(".scaleToggle", "aria-pressed"), "false");
  const [search] = await Promise.all([
    context.waitForEvent("page"), page.locator(".quickLinks a").first().click()
  ]);
  await search.waitForSelector(".bankDownloads");
  assert.equal(search.url(), archive + "#bank");
  assert.equal(page.url(), archive + "#home");
  await search.close();

  await page.click('#rail [data-mode="sessions"]');
  await page.click(".reviewDirectory summary");
  await page.waitForSelector(".reviewDirectory .sourceRow:not(.headers)");
  await page.locator(".reviewDirectory .actions button").last().click();
  await page.waitForSelector("#reader[open]");
  assert.equal(page.url(), archive + "#review42");
  await page.keyboard.press("Escape");
  // The close event restores the session URL asynchronously. Going to the
  // same bookmark before that happens does not dispatch a hashchange.
  await page.waitForURL(url => /^#review(?:\?|$)/.test(url.hash));
  assert.equal(await page.locator("#reader[open]").count(), 0);
  for (const key of ["review42", "report0", "report1", "report2", "report3"]) {
    await page.goto(archive + "#" + key);
    const doc = page.locator("#reader[open] .prose");
    await doc.waitFor();
    assert.equal(await doc.locator("blockquote").count(), 2);
    assert.match(await doc.locator("blockquote").first().innerText(), /Quoted & safe\s+Second line/);
    assert.equal(await doc.locator("img").count(), 0);
    const anchors = await doc.locator("a").evaluateAll(nodes => nodes.map(n => n.href));
    assert.deepEqual(anchors.slice(0, 2), [archive + "#home", archive + "#bank"]);
    assert.match(anchors[2], /#id=[0-9a-f]{12}&t=2/);
    const md = await download(page, "#reader .modalFoot button");
    assert.equal((md.match(/\]\(\.\/index\.html#/g) || []).length, 3);
    await doc.getByRole("link", {name:"Home", exact:true}).click();
    await page.waitForSelector(".spotlight");
    await page.waitForURL(archive + "#home");
    assert.equal(await page.locator("#reader[open]").count(), 0);
  }

  await page.goto(archive + "#bankS");
  const bank = await download(page, ".bankDownloads button");
  assert.match(bank, /\*\*[^*\n]+\*\* · availability/);
  assert.match(bank, /\| Reservations \| 1 \|/);
  assert.match(bank, /\]\(\.\/legacy-original\/复练清单\.md\)/);
  assert.equal((bank.match(/#id=\w+&t=2&card=0/g) || []).length, 2);
  assert.match(bank, /\]\(\.\/index\.html#review42\)/);
  await page.goto(archive + "#overview");
  await page.waitForSelector(".ovBody a.citation");
  const anchor = page.locator(".ovBody a.citation").first();
  assert.match(await anchor.getAttribute("href"), /#id=\w+&t=2/);
  const [copy] = await Promise.all([
    context.waitForEvent("page"), anchor.click({modifiers:["ControlOrMeta"]})
  ]);
  await copy.waitForSelector("#lines [aria-current]");
  assert.equal(await copy.innerText("#lines [aria-current] time"), "00:02");
  assert.equal(page.url(), archive + "#overview");
  await copy.close();
}

async function testEdits(context) {
  const page = await context.newPage();
  const demo = pageURL("demo/index.html");
  await page.goto(demo + "#bankP");
  const first = await page.locator("#atlas").evaluate(n => JSON.parse(n.textContent).sessions[0]);
  assert.equal(first.cards[0].t, 36);
  await page.getByRole("button", {name:"Edit card"}).first().click();
  await page.fill("#field-t", "43");
  await page.getByRole("button", {name:"Apply changes"}).click();
  const md = await download(page, ".bankDownloads button");
  const target = "./index.html#id=" + first.id + "&t=43&card=0";
  assert(md.includes("](" + target + ")"));
  const copy = await context.newPage();
  const edited = new URL(target, demo).href;
  for (const link of [edited, edited.replace("&card=0",""), edited.replace("card=0","card=99")]) {
    await copy.goto(link);
    await copy.waitForSelector("#lines [aria-current] time");
    assert.equal(await copy.innerText("#lines [aria-current] time"), "00:43");
  }
  await page.goto(edited);
  assert.equal(await page.innerText("#lines [aria-current] time"), "00:43");
  await copy.goto(demo + "#home");
  await copy.click(".scaleToggle");
  assert.equal(await copy.locator(".bar .fill").evaluateAll(items =>
    Math.max(...items.map(n => parseFloat(n.style.width)))), 100);
}

async function testStatic(context) {
  const page = await context.newPage();
  for (const name of ["out/index.html", "out/面试复练概览.html", "demo/index.html"]) {
    await page.goto(pageURL(name) + "#overview");
    const board = page.locator(".staticBoard");
    assert(await board.isVisible());
    assert.equal(await board.locator("section").count(), 5);
    assert.equal(await board.locator("img").count(), 0);
    const urls = await board.locator("a").evaluateAll(nodes => nodes.map(n => n.href));
    if (name.startsWith("out/")) {
      assert.equal(urls.length, 11);
      assert.equal(urls.filter(url => url.endsWith(".flac#t=2")).length, 5);
      assert.equal(await board.locator("table").count(), 1);
    }
    for (const url of urls) assert(fs.statSync(fileURLToPath(url)).isFile());
  }
}

async function run() {
  execFileSync(python, ["-c", 'import sys; from pathlib import Path; sys.path.insert(0, "tests"); ' +
    'from test_parity import make_archive; make_archive(Path(sys.argv[1]))', root]);
  execFileSync(python, ["-m", "interview_atlas", "demo", "-o", path.join(root, "demo")]);
  const browser = await chromium.launch({headless:true, executablePath:process.env.ATLAS_BROWSER || undefined,
    args:["--mute-audio", "--disable-sync", "--disable-background-networking"]});
  try {
    for (const task of [testLibrary, testEdits, testStatic]) {
      const ctx = await browser.newContext({offline:true, javaScriptEnabled:task !== testStatic,
        viewport:{width:1440,height:900}, acceptDownloads:true});
      ctx.setDefaultTimeout(8000);
      ctx.on("page", p => p.on("pageerror", e => errors.push(e.message)));
      await ctx.route(/^https?:/, route => {errors.push("Unexpected network request");return route.abort();});
      await task(ctx);
      await ctx.close();
    }
    assert.deepEqual(errors, []);
    console.log("Archive navigation, quotes, exports, edited positions and script-free reading passed.");
  } finally { await browser.close(); }
}

run().catch(e => {console.error(e);process.exitCode=1;})
  .finally(() => fs.rmSync(root, {recursive:true,force:true}));
