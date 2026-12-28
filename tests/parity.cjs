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

async function download(page, selector, filename) {
  const [item] = await Promise.all([page.waitForEvent("download"), page.locator(selector).click()]);
  if (filename) assert.equal(item.suggestedFilename(), filename);
  return fs.readFileSync(await item.path(), "utf8");
}

async function testLibrary(context) {
  const page = await context.newPage();
  for (const [name, hash] of [["面试检索与回听", "bank"], ["面试复练概览", "overview"], ["我的面试档案", "home"]]) {
    await page.goto(pageURL("out/" + name + ".html"));
    await page.waitForURL(archive + "#" + hash);
  }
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

  await page.click(".spotlight .pickSwitch");
  assert.equal(await page.locator('.spotlight a[href$="&t=5.25"]').count(), 1);
  const routes = selector => page.locator(selector).evaluateAll(nodes => nodes.map(n => n.hash));
  assert.deepEqual(await routes("#rail a[data-mode]"),
    await page.locator("#rail [data-mode]").evaluateAll(nodes => nodes.map(n =>
      "#" + ({videos:"video", transcripts:"text", sessions:"review", reports:"report"}[n.dataset.mode] || n.dataset.mode))));
  assert.deepEqual(await routes(".coverage a.bar"), ["#bankS"]);
  for (const hash of ["#report0","#report1","#report2","#report3"])
    assert((await routes("a.reportTile")).includes(hash));
  assert.deepEqual(await page.locator(".quickLinks a").evaluateAll(nodes =>
    nodes.slice(1,3).map(n => decodeURIComponent(n.pathname).split("/").pop())), ["复练清单.md","自动复练清单.md"]);
  const [category] = await Promise.all([
    context.waitForEvent("page"), page.locator(".coverage a.bar").click({modifiers:["ControlOrMeta"]})
  ]);
  await category.waitForSelector(".bankDownloads");
  assert.equal(category.url(), archive + "#bankS");
  assert.equal(await category.locator('.bankCategories a[aria-current="page"]').getAttribute("href"), archive + "#bankS");
  assert.equal(await category.locator(".bankCategories button:disabled").count(), 4);
  assert.equal(page.url(), archive + "#home");
  await category.close();
  await page.click('#rail [data-mode="bank"]');
  assert.deepEqual(await routes(".bankCategories a"), ["#bankS"]);
  await page.click('#rail [data-mode="videos"]');
  const folder = await page.locator('.quickLinks a[href*="legacy-original/"]').evaluate(n => n.href);
  assert.equal(folder, pageURL("out/legacy-original/01 original #1") + "/");
  assert(fs.statSync(fileURLToPath(folder)).isDirectory());
  await page.click('#rail [data-mode="audio"]');
  const link = page.locator('.sourceRow .actions a[href$="&t=0"]');
  assert.match(await link.getAttribute("href"), /#id=\w{12}&t=0$/);
  assert.equal(await page.locator(".sourceRow audio").count(), 1);
  const [silent] = await Promise.all([context.waitForEvent("page"), link.click()]);
  await silent.waitForSelector("#lines .segment");
  assert(await silent.locator("#transport audio").evaluate(a => a.paused && a.currentTime === 0));
  assert.equal(page.url(), archive + "#audio");
  await silent.close();

  await page.click('#rail [data-mode="sessions"]');
  assert(await page.locator(".reviewDirectory").evaluate(node => node.open));
  await page.click(".reviewDirectory summary");
  assert(await page.locator(".reviewDirectory .sourceTable").isHidden());
  await page.click(".reviewDirectory summary");
  await page.waitForSelector(".reviewDirectory .sourceRow:not(.headers)");
  await page.locator('.reviewDirectory .actions a[href$="#review42"]').last().click();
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
    const file = key === "review42" ? "review-1.md" : "original-" + (Number(key.at(-1)) + 1) + ".md";
    const md = await download(page, "#reader .modalFoot button", file);
    assert.equal((md.match(/\]\(\.\/index\.html#/g) || []).length, 3);
    await doc.getByRole("link", {name:"Home", exact:true}).click();
    await page.waitForSelector(".spotlight");
    await page.waitForURL(archive + "#home");
    assert.equal(await page.locator("#reader[open]").count(), 0);
  }

  for (const [i, key] of ["frequency", "gaps", "expression", "timeline"].entries()) {
    await page.goto(archive + "#analysis" + i);
    const md = await download(page, "#reader[open] .modalFoot button", "analysis-" + key + ".md");
    assert(!md.includes("Quoted &amp; safe"));
    await page.keyboard.press("Escape");
    await page.waitForURL(archive + "#report");
  }

  await page.goto(archive + "#bankS");
  const bank = await download(page, ".bankDownloads button");
  assert(bank.startsWith("# 情景设计\n\nExplain the plan"));
  assert.match(bank, /\*\*[^*\n]+\*\* · availability/);
  assert(bank.indexOf("## Planting") >= 0 && bank.indexOf("## Planting") < bank.indexOf("## Reservations"));
  assert(bank.indexOf("| Planting |") >= 0 && bank.indexOf("| Planting |") < bank.indexOf("| Reservations |"));
  assert.match(bank, /\| Reservations \| 1 \|/);
  assert.match(bank, /\]\(\.\/legacy-original\/复练清单\.md\)/);
  assert.equal((bank.match(/#id=\w+&t=2&card=0/g) || []).length, 2);
  assert.match(bank, /\]\(\.\/index\.html#review42\)/);
  await page.goto(archive + "#overview");
  await page.waitForSelector(".ovBody a.citation");
  assert.deepEqual(await page.locator("footer.quickLinks a").evaluateAll(nodes => nodes.map(n => n.href)),
    ["https://github.com/example/orchard", "https://github.com/example/garden"]);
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
  assert.equal(await page.locator(".bankCategories a").count(), 5);
  assert.equal(await page.locator('.bankCategories a[aria-current="page"]').getAttribute("href"), demo + "#bankP");
  const first = await page.locator("#atlas").evaluate(n => JSON.parse(n.textContent).sessions[0]);
  assert.equal(first.cards[0].t, 36);
  await page.getByRole("button", {name:"Edit card"}).first().click();
  await page.fill("#field-t", "43");
  await page.getByRole("button", {name:"Apply changes"}).click();
  const md = await download(page, ".bankDownloads button");
  // The file being linked still has this card at 36 s. Do not advertise a
  // card ordinal at 43 s until the edited HTML is itself opened.
  const target = "./index.html#id=" + first.id + "&t=43";
  assert(md.includes("](" + target + ")"));
  assert(!md.includes(target + "&card="));
  const copy = await context.newPage();
  const edited = new URL(target, demo).href;
  for (const link of [edited, edited + "&card=0", edited + "&card=99"]) {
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

async function testFractional(context) {
  const build = (...args) => execFileSync(python, ["-c",
    'import sys; from pathlib import Path; sys.path.insert(0, "tests"); ' +
    'from test_parity import make_fractional; make_fractional(Path(sys.argv[1]), *sys.argv[2:])', root, ...args]);
  const page = await context.newPage(), player = await context.newPage();
  const answer = "    First line\n\n- example\n    if ready:\n        run()\n\treturn";
  const note = "One\n\n2. Two\n</pre><img src=x> [unsafe](file:secret)";
  const doc = "#reader[open] .modalFoot button";
  build("initial","out");
  for (const folder of ["initial", "rebuilt", "reused"]) {
    const index = pageURL(folder + "/index.html");
    await page.goto(index + "#bankP");
    const session = await page.locator("#atlas").evaluate(n => JSON.parse(n.textContent).sessions.find(s => !s.legacyId));
    if(folder==="initial"){
      const copy=await page.locator("#atlas").evaluate(n=>JSON.parse(n.textContent));
      copy.legacy.featured.links=[{id:session.id,t:0.75,label:"Tools"}];
      const filename=path.join(root,"pick.html");
      const html=fs.readFileSync(fileURLToPath(index),"utf8");
      fs.writeFileSync(filename,html.replace(/(<script type="application\/json" id="atlas">)(.*?)(<\/script>)/s,
        (_,start,data,end)=>start+JSON.stringify(copy).replaceAll("<","\\u003c")+end));
      await player.goto(pageURL("pick.html")+"#home");
      await player.locator(".pickSwitch").click();
      await player.locator(".spotlight button.action").click();
      assert((await player.locator(".quiz h3").textContent()).includes("Tools"));
    }
    const expected = folder === "initial" ? [0.25,0.75] : [0.75,3.75];
    assert.deepEqual(session.cards.map(c => c.t), expected);
    const targets = new Set();
    function check(md, source) {
      const found = new Set();
      for (const [, href] of md.matchAll(/\]\(([^()]+#id=[a-f0-9]+&t=[^)]*?&card=\d+)\)/g)) {
        const url = new URL(href, source), params = new URLSearchParams(url.hash.slice(1));
        if (params.get("id") !== session.id) continue;
        const id = Number(params.get("card"));
        assert.equal(Number(params.get("t")), expected[id], href);
        assert.equal(url.href.split("#")[0], index);
        found.add(id);
        targets.add(url.href);
      }
      assert.deepEqual([...found].sort(), [0,1], source);
    }
    function checkText(md) {
      assert(md.includes("<pre>" + answer + "</pre>"));
      assert(md.includes("One\n\n2. Two\n&lt;/pre&gt;&lt;img src=x&gt;"));
      assert(!md.includes("](file:secret)"));
    }
    const bank = await download(page, ".bankDownloads button", "projects.md");
    check(bank, index);
    if (folder !== "initial") checkText(bank);
    for (const name of ["04-reviews/" + session.id + ".md", "06-analysis/frequency.md",
                        "05-question-bank/projects.md", "分类题库.md", "自动复练清单.md"]) {
      const source = pageURL(folder + "/" + name);
      const md = fs.readFileSync(fileURLToPath(source), "utf8");
      check(md, source);
      if (folder !== "initial" && name.endsWith("projects.md")) checkText(md);
    }
    for (const [route, name] of [["analysis0", "analysis-frequency.md"], ["review" + session.id, "review-2.md"]]) {
      await page.goto(index + "#" + route);
      check(await download(page, doc, name), index);
      await page.keyboard.press("Escape");
      await page.waitForURL(u => /^#(?:report|review)(?:\?|$)/.test(u.hash));
    }
    assert.equal(targets.size, 2);
    for (const url of targets) {
      await player.goto(url);
      const t = Number(new URLSearchParams(new URL(url).hash.slice(1)).get("t"));
      await player.waitForFunction(t => {
        const a = document.querySelector("#transport audio");
        return a && a.paused && !a.seeking && a.readyState && Math.abs(a.currentTime - t) < 0.001;
      }, t);
    }
    if (folder === "initial") {
      await page.goto(index + "#bankP");
      await page.getByRole("button", {name:"编辑卡片"}).first().click();
      await page.fill("#field-t", "3.75");
      await page.fill("#field-a", answer);
      await page.fill("#field-note", note);
      await page.getByRole("button", {name:"保存到当前页", exact:true}).click();
      const changed = await download(page, ".bankDownloads button", "projects.md");
      checkText(changed);
      assert(changed.includes("#id=" + session.id + "&t=3.75)"));
      assert(!changed.includes("&t=3.75&card="));
      await page.getByRole("button", {name:"导出", exact:true}).first().click();
      const json = await download(page, "#export .downloadOption button.outline", "interview-atlas-edits.json");
      assert.equal(JSON.parse(json).reviews[0].cards[1].a, answer);
      fs.writeFileSync(path.join(root,"edits.json"), json);
      build("rebuilt","initial","edits.json");
      build("reused","rebuilt");
    }
  }
}

async function testStableOrigins(context) {
  const dest = name => path.join(root, name);
  const run = (...args) => execFileSync(python, ["-m", "interview_atlas", "build", dest("source"), ...args]);
  fs.mkdirSync(dest("source"));
  // Distinct lines, shared second and UTF-16 surrogate pairs in a transcript.
  const names = ["Earlier", "Left 🍌", "Right 🥝", "Later"];
  const times = [1, 5, 5, 11];
  const clock = n => "00:00:" + String(n).padStart(2, "0") + ",000";
  fs.writeFileSync(dest("source/pair.srt"), names.map((q,i) =>
    [i+1, clock(times[i]) + " --> " + clock(times[i]+1), q].join("\n")).join("\n\n"));
  fs.writeFileSync(dest("source/pair.review.json"), JSON.stringify({
    cards: names.map((q,i) => ({q,t:times[i],category:"projects",topic:"Fruit",a:"Reply " + i}))
  }));
  run("-o", dest("pair"));
  const page = await context.newPage(), player = await context.newPage();
  const index = pageURL("pair/index.html");
  await page.goto(index+"#bankP?view=multiple");
  const row = i => page.locator(".questionList details").nth(i);
  const links = await page.locator(".questionList .jump").evaluateAll(nodes => nodes.map(n => n.hash));
  assert.equal(links.length,4);
  assert.match(links[1], /&card=1&line=1\.[0-9a-z]+$/);
  assert.match(links[2], /&card=2&line=2\.[0-9a-z]+$/);
  assert(!links.some(url=>/Left|Right/.test(url)));
  const bank = fs.readFileSync(dest("pair/05-question-bank/projects.md"),"utf8");
  assert(bank.includes(links[1]) && bank.includes(links[2]));
  async function verify(url, q) {
    await player.goto(url);
    await player.waitForFunction(want=>document.querySelector("#lines [aria-current] span")?.textContent===want,q);
  }
  await row(0).locator(".editTools .square").click();
  await page.fill("#field-t","9");
  await page.click("#editor .action");
  await row(0).locator(".editTools .square").click();
  await page.fill("#field-q","Renamed only");
  await page.click("#editor .action");
  const changed=await download(page,".bankDownloads button");
  assert(changed.includes("Renamed only") && changed.includes(links[1]));
  assert(changed.includes("&t=9)") && !changed.includes("&t=9&card="));
  await page.click("#saveState button");
  fs.writeFileSync(dest("pair/saved.html"),await download(page,"#export .action"));
  fs.writeFileSync(dest("fix.json"),await download(page,"#export .downloadOption button.outline"));
  run("--edits",dest("fix.json"),"-o",dest("round2"));
  run("--reuse",dest("round2"),"-o",dest("round3"));
  for (const name of ["pair/index.html","pair/saved.html","round2/index.html","round3/index.html"]) {
    for(const i of [1,2]) await verify(pageURL(name)+links[i],names[i]);
  }
  const untimed = dest("plain");
  fs.mkdirSync(untimed);
  fs.writeFileSync(path.join(untimed,"repeat.txt"),"Q: Repeat?\nA: One.\nQ: Repeat?\nA: Two.");
  execFileSync(python,["-m","interview_atlas","build",untimed,"-o",dest("plainOut")]);
  const blank=await context.newPage();
  await blank.goto(pageURL("plainOut/index.html")+"#bank?view=lines");
  await blank.locator("#content .segment").nth(2).click();
  await blank.locator("#drawerTitle .readLink").click();
  assert((await blank.innerText("#editor")).includes("Line 3"));
  await blank.fill("#field-q","A new name");
  await blank.fill("#field-topic","Checks");
  await blank.fill("#field-a","Last");
  await blank.click("#editor .action");
  await blank.locator("article .jump").last().click();
  assert.match(await blank.innerText("#lines [aria-current] time"),/Line 3/);
}

async function testStatic(context) {
  const page = await context.newPage();
  for (const name of ["out/index.html", "out/面试复练概览.html", "demo/index.html"]) {
    await page.goto(pageURL(name) + "#overview");
    const board = page.locator(".staticBoard");
    assert(await board.isVisible());
    assert.equal(await board.locator("section").count(), 5);
    assert.equal(await board.locator("img").count(), 0);
    const urls = await board.locator("section a").evaluateAll(nodes => nodes.map(n => n.href));
    if (name.startsWith("out/")) {
      assert.equal(urls.length, 11);
      assert.equal(await board.locator("ul li").count(), 5);
      assert.deepEqual(await board.locator("footer a").evaluateAll(nodes => nodes.map(n => n.href)),
        ["https://github.com/example/orchard", "https://github.com/example/garden"]);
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
    for (const task of [testLibrary, testEdits, testFractional, testStableOrigins, testStatic]) {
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
