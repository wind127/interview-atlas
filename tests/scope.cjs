// Synthetic sessions exercise intersections, bilingual metadata and both line readers.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-scope-"));
const source = path.join(work, "source"), output = path.join(work, "archive");
fs.mkdirSync(source);
for (const name of ["Elm", "Fir"]) {
  fs.writeFileSync(path.join(source, name + ".txt"), "Q: Which tree?\nA: " + name);
}
execFileSync(process.env.PYTHON || "python", ["-m", "interview_atlas", "build", source, "-o", output, "--offline"]);
const file = path.join(output, "index.html"), url = pathToFileURL(file).href;
const html = fs.readFileSync(file, "utf8");
const original = html.match(/<script type="application\/json" id="atlas">([\s\S]*?)<\/script>/)[1];
const data = JSON.parse(original);
const card = (category, topic, tag) => ({ category, topic, tag, q: "Explain " + topic, a: "Example", t: 0 });
const [elm, fir] = data.sessions;
elm.cards = [card("fundamentals", "Trees", "A"), card("fundamentals", "Shared", "B")];
fir.cards = [card("projects", "Shared", "A"), card("fundamentals", "Retries", "B")];
for (const [i, s] of data.sessions.entries()) {
  s.name = i ? "Fir" : "Elm";
  s.segments = Array.from({ length: i ? 107 : 128 }, (_, n) => ({
    text: s.name + " needle " + n, start: n, end: n + 1
  }));
}
Object.assign(elm, {
  legacyId: "01", reviewText: "# Elm review", plain: "01-sources/plain/" + elm.id + ".txt",
  transcript: "03-transcripts/" + elm.id + ".srt", audio: "02-audio/" + elm.id + ".wav",
  video: pathToFileURL(path.join(work, "recording.mp4")).href
});
Object.assign(fir, {
  reviewText: "", plain: "03-transcripts/" + fir.id + ".txt",
  transcript: "03-transcripts/" + fir.id + ".txt", audio: "../untrusted.mp3", video: "//invalid.example/file.mp4"
});
const fixture = path.join(output, "scopes.html"), bank = pathToFileURL(fixture).href + "#bank";
data.legacy = { checklist: "# Practice selections", catalog: [{ name: "复练清单.md" }] };
fs.writeFileSync(fixture, html.replace(original, () => JSON.stringify(data)));

async function check() {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.ATLAS_BROWSER || undefined,
    args: ["--disable-background-networking", "--disable-sync", "--mute-audio"] });
  try {
    const page = await browser.newPage({ offline: true });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", req => { if (!req.url().startsWith("file:")) errors.push(req.url()); });
    await page.route(/^https?:/, route => route.abort());
    const input = name => page.getByRole("combobox", { name, exact: true });
    const button = name => page.getByRole("button", { name, exact: true }).first();
    const query = async value => { await page.fill("#search", value); await page.press("#search", "Enter"); };
    const pressed = async name => assert.equal(await button(name).getAttribute("aria-pressed"), "true");
    const topic = input("主题"), scope = input("场次范围"), cat = input("分类");
    const topics = () => topic.locator("option").allTextContents();
    const links = selector => page.locator(selector + " a").evaluateAll(nodes =>
      nodes.map(n => n.hash || decodeURIComponent(n.href.split("/").at(-1))));
    const lines = page.locator("#content .segment span");
    const expected = data.sessions.flatMap(s => s.segments.map(l => l.text));
    const width = async size => {
      await page.setViewportSize({ width: size, height: 710 });
      assert(await page.evaluate(() => ["body", "#paper", "#content"].every(sel => {
        const n = document.querySelector(sel);
        return n.scrollWidth <= n.clientWidth + 1;
      })), "Horizontal overflow at " + size);
    };
    await page.goto(bank);
    await topic.selectOption("Trees");
    await scope.selectOption(fir.id);
    assert.equal(await topic.inputValue(), "", "Switching sessions clears an impossible topic");
    assert.deepEqual(await topics(), ["全部主题", "Shared", "Retries"]);
    await pressed("题卡 · 2");
    await topic.selectOption("Shared");
    await input("标签").selectOption("A");
    await scope.selectOption(elm.id);
    assert.equal(await input("标签").inputValue(), "");
    assert.equal(await topic.inputValue(), "Shared");
    await pressed("题卡 · 1");
    await cat.selectOption("fundamentals");
    await scope.selectOption(fir.id);
    assert.equal(await topic.inputValue(), "", "Topic exists in the new session but in another category");
    assert.deepEqual(await topics(), ["全部主题", "Retries"]);
    await pressed("题卡 · 1");
    await scope.selectOption(elm.id);
    await query("项目深挖");
    await pressed("当前筛选");
    await pressed("题卡 · 0");
    await button("全库搜索").click();
    await pressed("题卡 · 1");
    assert.equal(await page.locator(".question").innerText(), "Explain Shared");
    assert.equal(await page.locator(".sessionResources").count(), 0);
    await page.click("#clear");
    await pressed("题卡 · 2");
    assert.equal(await scope.inputValue(), elm.id);
    await query("FunDaMentals");
    assert.deepEqual(await page.locator("#choices small mark").allInnerTexts(), ["Fundamentals", "Fundamentals"]);
    assert.equal(await page.locator(".categoryAlias mark").innerText(), "Fundamentals");
    assert.match(await page.locator(".categoryAlias").innerText(), /分类别名/);
    await button("多题阅读").click();
    assert.deepEqual(await page.locator("summary .categoryAlias mark").allInnerTexts(), ["Fundamentals", "Fundamentals"]);
    await page.click("#translate");
    await query("八股知识 Elm");
    assert.deepEqual(await page.locator("summary .categoryAlias mark").allInnerTexts(), ["八股知识", "八股知识"]);
    await page.click("#translate");
    await page.click("#reset");
    assert.deepEqual(await links(".bankResources"), [
      "#home", "#overview", "复练清单.md", "自动复练清单.md", "分类题库.md", "面试知识库.md"
    ]);
    await button("逐条转写 · 235").click();
    assert.match(await page.innerText(".transcriptNote"), /自动识别.*未区分说话人.*人名、术语和数字.*回听/);
    await scope.selectOption(elm.id);
    assert.equal(await input("转写浏览方式").inputValue(), "all");
    assert.deepEqual(await lines.allInnerTexts(), expected.slice(0, 128));
    await input("转写浏览方式").selectOption("pages");
    assert.equal(await lines.count(), 40);
    await page.reload();
    await page.waitForSelector("#hit-0");
    assert.equal(await lines.count(), 40);
    await input("转写浏览方式").selectOption("all");
    assert.deepEqual(await lines.allInnerTexts(), expected.slice(0, 128));
    await page.reload();
    await page.waitForSelector("#hit-127");
    assert.equal(await lines.count(), 128);
    await page.click("#reset");
    await query("needle");
    await pressed("逐条转写 · 235");
    assert.equal(await lines.count(), 40);
    const group = page.locator(".hitGroup a").first();
    assert.equal(await group.innerText(), "Elm");
    assert.equal(new URL(await group.getAttribute("href")).hash, "#bank?scope=" + elm.id + "&view=lines");
    await group.click();
    await pressed("逐条转写 · 128");
    assert.equal(await scope.inputValue(), elm.id);
    assert.equal(await page.inputValue("#search"), "needle");
    assert.deepEqual(await links(".sessionResources"), ["#review01", elm.id + ".txt", elm.id + ".srt", elm.id + ".wav", "recording.mp4"]);
    for (const size of [320, 390, 768, 1280]) await width(size);
    await page.locator('.sessionResources a[href$="#review01"]').click();
    assert.match(await page.innerText("#reader .modalBody"), /Elm review/);
    await page.keyboard.press("Escape");
    await page.locator("#reader").waitFor({ state: "hidden" });
    await scope.selectOption(fir.id);
    assert.deepEqual(await links(".sessionResources"), [fir.id + ".txt"]);
    await page.click("#reset");
    await pressed("逐条转写 · 235");
    await input("转写浏览方式").selectOption("continuous");
    assert.deepEqual(await lines.allInnerTexts(), expected.slice(0, 100));
    const more = button("再加载 100 条");
    await more.scrollIntoViewIfNeeded();
    const offset = () => page.locator("#paper").evaluate(n => n.scrollTop);
    const before = await offset();
    await more.click();
    assert(Math.abs(await offset() - before) < 2);
    assert.deepEqual(await lines.allInnerTexts(), expected.slice(0, 200));
    assert.deepEqual(await page.locator(".hitGroup a").allInnerTexts(), ["Elm", "Fir"]);
    await button("再加载 35 条").click();
    assert.deepEqual(await lines.allInnerTexts(), expected);
    assert.equal(await page.locator(".hitGroup").count(), 2);
    await page.reload();
    assert.deepEqual(await lines.allInnerTexts(), expected);
    await query("needle");
    assert.equal(await lines.count(), 100);
    await page.locator("#choices .choice").last().click();
    assert.equal(await lines.count(), 200);
    assert.equal(await page.locator("#choices .choice.active strong").innerText(), "Fir");
    assert.equal(await page.locator("#hit-128 span").innerText(), "Fir needle 0");
    await page.locator("#choices .choice").first().click();
    assert.equal(await lines.count(), 200, "Jumping back keeps the loaded rows");
    assert.equal(await page.locator("#choices .choice.active strong").innerText(), "Elm");
    await page.locator("#choices .choice").last().click();
    await page.locator(".hitGroup a").last().click();
    await pressed("逐条转写 · 107");
    assert.equal(await scope.inputValue(), fir.id);
    assert.equal(await lines.count(), 100);
    assert(!/Fir|needle/.test(page.url() + await page.title() + await page.evaluate(() => JSON.stringify(history.state))));
    await page.goBack();
    await pressed("逐条转写 · 235");
    assert.equal(await lines.count(), 200);
    assert.equal(await page.inputValue("#search"), "needle");
    await input("转写浏览方式").selectOption("pages");
    assert.deepEqual(await lines.allInnerTexts(), expected.slice(0, 40));
    await page.goto(url + "#bank");
    assert.deepEqual(await links(".bankResources"), ["#home", "#overview", "复练清单.md", "分类题库.md", "面试知识库.md"]);
    assert.deepEqual(errors, []);
    console.log("Session intersections, aliases, resource links and continuous transcript reading passed.");
  } finally { await browser.close(); }
}
check().catch(error => { console.error(error); process.exitCode = 1; });
