// Follow edited, downloaded and rebuilt links in real offline readers made from fictional data.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { pathToFileURL, fileURLToPath } = require("node:url");
const { chromium } = require("playwright");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-migration-"));
const file = name => path.join(dir,name);
const url = name => pathToFileURL(file(name)).href;
const read = name => fs.readFileSync(file(name),"utf8");
function write(name,body) {
  fs.mkdirSync(path.dirname(file(name)),{recursive:true});
  fs.writeFileSync(file(name),body);
}
const cli = (...args) => execFileSync(process.env.PYTHON||"python",["-m","interview_atlas",...args],
  {encoding:"utf8",stdio:"pipe"});
const migrate = (dest,...args) => cli("migrate",file("old"),"--add",file("add"),"-o",file(dest),...args);
const verify = dest => cli("verify",file(dest),"--source",file("old"));
const payload = dest => JSON.parse(read(dest+"/index.html").match(
  /<script type="application\/json" id="atlas">([\s\S]*?)<\/script>/)[1]);
const name = "同名 & 组合";
const questions = ["甲追问是什么？","乙追问是什么？","相同追问？","相同追问？"];
const revised = "改写后的乙追问";
const edited = "initial/重命名 (A) & #1";

function legacy() {
  const db = {rows:[],reviews:[],docs:{},groups:{K1:"方向"},reports:["A","B","C","D"]};
  const items = [];
  for(const id of ["01","02"]) {
    const card = {t:1.75,q:"旧问题"+id,a:"旧答"+id,note:"继续",tag:"原标签"};
    const item = {id,name,date:"2026-02-01",duration:8,summary:"旧场"+id,cards:[card],
      segments:[[1.75,2.25,card.q],[3,4,card.a]],audio:id+".flac",txt:id+".txt",srt:id+".srt"};
    db.rows.push({...card,k:id,i:id,cat:"K",g:"K1"});
    db.reviews.push({id,n:name,count:1,src:id+".mp4"});
    items.push(item);
    // The importer copies the indexed audio as bytes. This suite checks links and text, not decoding.
    write("old/"+item.audio,"synthetic placeholder");
    write("old/"+item.txt,"[00:00:01 - 00:00:02] "+card.q+"\n[00:00:03 - 00:00:04] "+card.a);
    write("old/"+item.srt,"1\n00:00:01,750 --> 00:00:02,250\n"+card.q+
      "\n\n2\n00:00:03,000 --> 00:00:04,000\n"+card.a);
  }
  for(const key of ["review01","review02","report0","report1","report2","report3"]) {
    const doc = "notes/"+key+".md";
    db.docs[key] = [key,"",doc];
    write("old/"+doc,"# "+key+"\n\n"+[
      '[含\\]括号](../player.html#id=01&t=1.75 "标题")',
      "[嵌套[阶段]](../player.html#id=02&t=3)",
      "[资料[附件]](<../附录 (v1).txt>)",
      "[不存在[附件]](../missing.txt)"
    ].join("\n\n"));
  }
  write("old/附录 (v1).txt","local reference");
  write("old/library.js","window.LIBRARY="+JSON.stringify({items})+";");
  write("old/我的面试档案.html",'<script type="application/json" id="knowledge">'+JSON.stringify(db)+"</script>");
}
function addition(stem,date) {
  const cards = questions.map((q,i)=>({q,a:stem+"作答"+i,t:0,note:"对照"+i,
    category:"fundamentals",topic:"方向"}));
  write("add/"+stem+".txt",cards.map(c=>"Q: "+c.q+"\nA: "+c.a).join("\n"));
  write("add/"+stem+".review.json",JSON.stringify({name,date,summary:stem,cards}));
}
const params = href => new URLSearchParams(new URL(href).hash.slice(1));
const targets = (md,base) => Array.from(md.matchAll(/\]\(([^()\s]+)\)/g),m=>new URL(m[1],base).href);
async function line(page,index,body) {
  await page.locator("#lines .segment:nth-child("+(index+1)+")[aria-current=true]").waitFor();
  assert((await page.locator("#lines [aria-current=true]").innerText()).includes(body));
}
async function main() {
  legacy();
  addition("one/demo","2025-01-02");
  addition("two/demo","2026-04-05");
  assert.match(migrate("initial"),/Reader vs SRT: 2 matched/);
  verify("initial");
  const before = payload("initial");
  const current = before.sessions.find(s=>s.summary==="one/demo");
  const old = id => before.sessions.find(s=>s.legacyId===id);
  assert.equal(before.sessions.length,4);
  assert.equal(before.legacy.inert,6);
  assert.equal(before.legacy.timestamps,12);
  const browser = await chromium.launch({headless:true,executablePath:process.env.ATLAS_BROWSER||undefined,
    args:["--disable-background-networking","--disable-sync","--mute-audio"]});
  try {
    const context = await browser.newContext({offline:true,acceptDownloads:true,locale:"zh-CN"});
    context.setDefaultTimeout(12000);
    const errors = [];
    context.on("page",page=>page.on("pageerror",e=>errors.push(e.message)));
    await context.route(/^https?:/,r=>{errors.push("remote request");return r.abort()});
    const p = await context.newPage(), other = await context.newPage();
    const initial = "initial/index.html", snapshot = edited+".html";
    const open = (hash,entry=initial) => p.goto(url(entry)+"#"+hash);
    const session = () => open("id="+current.id);
    async function download(selector,saveAs) {
      const event = p.waitForEvent("download");
      await p.locator(selector).click();
      const item = await event;
      if(saveAs) await item.saveAs(file(saveAs));
      return fs.readFileSync(await item.path(),"utf8");
    }
    const reviewDownload = () => download("#reader .modalFoot button");
    const categoryDownload = () => download(".bankDownloads button");
    const pencil = index => p.locator(".single .editTools button.square").nth(index).click();
    async function remove(index) {
      await pencil(index);
      await p.locator("#editor .remove").click();
      await p.locator(".danger").click();
    }
    async function edit(index,fields) {
      await pencil(index);
      for(const [key,value] of Object.entries(fields)) await p.locator("#field-"+key).fill(value);
      await p.locator("#editor button[type=submit]").click();
    }
    async function follow(href,entry,index) {
      assert.equal(fileURLToPath(href),file(entry));
      assert.equal(params(href).get("id"),current.id);
      assert.equal(params(href).get("t"),"0");
      assert.equal(params(href).get("line")?.split(".")[0],String(index));
      // A new document must resolve the link with no state from the originating page.
      await other.goto("about:blank");
      await other.goto(href);
      await line(other,index,questions[index/2]);
    }

    // T04. Editing just the prompt retains the original untimed source.
    await session();
    await edit(1,{q:revised});
    await p.locator(".single article a.jump").nth(1).click();
    await line(p,2,questions[1]);
    await p.keyboard.press("Escape");
    // T03. The last follow-up has the same prompt but a different answer.
    await session();
    await remove(2);
    await remove(0);
    await p.locator(".single article a.jump").last().click();
    await line(p,6,questions[3]);
    assert((await p.locator("#lines .segment").nth(7).innerText()).includes("one/demo作答3"));
    await p.keyboard.press("Escape");

    // T01. A category downloaded before HTML export must still work in the original HTML.
    await open("bankK");
    const live = await categoryDownload();
    assert(live.includes(revised));
    const linksFor = (body,entry) => targets(body,url(entry)).filter(h=>params(h).get("id")===current.id);
    const fromBank = linksFor(live,initial);
    assert(fromBank.length>=2);
    await follow(fromBank[0],initial,2);
    await follow(fromBank.at(-1),initial,6);

    // T07. Export one legacy and one appended session together before inserting a new, earlier session.
    await open("id="+old("01").id);
    await edit(0,{q:"修订旧问题",a:"首行\n\n  保留缩进 <test> & 样例",t:"4.65"});
    await open("manage");
    await p.locator(".manage button.action").click();
    await download("#export .downloadOption button.action",snapshot);
    const edits = JSON.parse(await download("#export .downloadOption button.outline",edited+".json"));
    await p.locator("#export .square").click();
    assert.equal(edits.reviews.length,2);
    const editedCards = edits.reviews.find(s=>s.id===current.id).cards;
    assert.deepEqual(editedCards.map(c=>c.sourceRef.split(".")[0]),["2","6"]);

    // T02. The review is a build-time snapshot. Test its inline action, copied href and downloaded Markdown.
    await open("review"+current.id,snapshot);
    const second = p.locator("#reader .prose li, #reader .prose p").filter({hasText:questions[1]}).locator("a").first();
    const copied = await second.evaluate(a=>a.href);
    const review = await reviewDownload();
    const row = review.split("\n").find(text=>text.includes(questions[1])&&text.includes("]("));
    await follow(copied,snapshot,2);
    await follow(linksFor(row,snapshot)[0],snapshot,2);
    await second.click();
    await line(p,2,questions[1]);

    // T05, T08. A renamed HTML file remains the target even with escaped labels and a fragment in its name.
    await open("bankK",snapshot);
    const savedBank = await categoryDownload();
    await follow(linksFor(savedBank,snapshot)[0],snapshot,2);
    const moved = targets(savedBank,url(snapshot)).find(h=>params(h).get("id")===old("01").id);
    assert.equal(fileURLToPath(moved),file(snapshot));
    assert.equal(params(moved).get("t"),"4.65");
    for(const hash of ["review01","report0"]) {
      await open(hash,snapshot);
      const reader = p.locator("#reader");
      const doc = await reviewDownload();
      for(const [label,encoded,id,t] of [["含]括号","含&#93;括号","01","1.75"],
                                        ["嵌套[阶段]","嵌套&#91;阶段&#93;","02","3"]]) {
        const href = await reader.locator("a").filter({hasText:label}).evaluate(a=>a.href);
        assert.equal(params(href).get("id"),old(id).id);
        assert.equal(params(href).get("t"),t);
        const md = doc.split("\n").find(row=>row.includes("["+encoded+"]("));
        const fromReport = targets(md,url(snapshot))[0];
        assert.equal(fileURLToPath(fromReport),file(snapshot));
        assert.equal(new URL(fromReport).hash,new URL(href).hash);
        assert.equal(fileURLToPath(href),file(snapshot));
        await other.goto(href);
        await line(other,id==="01"?0:1,id==="01"?"旧问题01":"旧答02");
      }
      const attachment = reader.locator("a").filter({hasText:"资料[附件]"});
      assert.equal(fs.readFileSync(new URL(await attachment.evaluate(a=>a.href)),"utf8"),"local reference");
      assert.equal(await reader.locator("a").filter({hasText:"不存在[附件]"}).count(),0);
    }
    await open("analysis0",snapshot);
    const reportLinks = targets(await reviewDownload(),url(snapshot)).filter(h=>params(h).has("id"));
    assert(reportLinks.length);
    assert(reportLinks.every(h=>fileURLToPath(h)===file(snapshot)));

    addition("third/demo","2024-01-01");
    migrate("rebuilt","--reuse",file("initial"),"--edits",file(edited+".json"));
    migrate("reused","--reuse",file("rebuilt"));
    verify("reused");
    const after = payload("rebuilt");
    assert.deepEqual(payload("reused"),after);
    assert.equal(after.sessions.length,5);
    assert.equal(after.sessions[0].summary,"third/demo");
    assert(after.sessions.every(s=>s.name===name));
    const retained = after.sessions.find(s=>s.id===old("01").id).cards[0];
    assert.equal(retained.legacyKey,"01");
    assert.equal(retained.t,4.65);
    assert.equal(retained.q,"修订旧问题");
    assert.equal(retained.a,"首行\n\n  保留缩进 <test> & 样例");
    assert.equal(after.sessions.find(s=>s.summary==="two/demo").cards.length,4);
    const rebuilt = after.sessions.find(s=>s.id===current.id);
    assert.deepEqual(rebuilt.cards.map(c=>c.q),[revised,questions[3]]);
    assert.equal(rebuilt.cards[1].a,"one/demo作答3");
    assert.deepEqual(rebuilt.cards.map(c=>c.sourceRef),editedCards.map(c=>c.sourceRef));
    for(const entry of [snapshot,"rebuilt/index.html","reused/index.html"]) {
      for(const [i,index] of [[0,2],[1,6]]) {
        await open("id="+current.id,entry);
        const jump = p.locator(".single article a.jump").nth(i);
        await follow(await jump.evaluate(a=>a.href),entry,index);
        await jump.click();
        await line(p,index,questions[index/2]);
        await p.keyboard.press("Escape");
        await p.locator("#drawer").waitFor({state:"hidden"});
      }
    }

    // T06. Disagreement survives as a warning. Library cues, manual edits and exact attachments all survive.
    write("old/01.txt","单独修订的文本");
    write("old/01.srt","1\n00:00:02,400 --> 00:00:03,700\n单独修订的字幕");
    for(const output of [migrate("changed","--reuse",file("reused")),verify("changed")]) {
      assert.match(output,/Reader vs TXT: 1 matched, 1 different/);
      assert.match(output,/Reader vs SRT: 1 matched, 1 different/);
    }
    const changed = payload("changed");
    const preserved = changed.sessions.find(s=>s.id===old("01").id);
    assert.deepEqual(preserved.segments,old("01").segments);
    assert.deepEqual(preserved.cards,[retained]);
    assert.deepEqual(changed.legacy.transcriptChecks[preserved.id],{txt:"different",srt:"different"});
    assert.equal(read("changed/"+preserved.plain),read("old/01.txt"));
    assert.equal(read("changed/"+preserved.transcript),read("old/01.srt"));
    await open("manage","changed/index.html");
    const warning = p.locator(".manage button").filter({hasText:"TXT / SRT"});
    await warning.click();
    assert((await p.locator(".single article").first().innerText()).includes("修订旧问题"));
    assert.deepEqual(errors,[]);
    console.log("Migration T01–T08 passed across live edits, Markdown, HTML, rebuild and reuse.");
  } finally {
    await browser.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1});
