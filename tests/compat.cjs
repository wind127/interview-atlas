// Exercise the importer, public aliases and the transfer bookmark on fictional local pages.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { execFileSync } = require("node:child_process");
const { pathToFileURL } = require("node:url");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-compat-"));
const to = name => path.join(tmp, name);
const url = name => pathToFileURL(to(name)).href;
const write = (name,body) => {
  fs.mkdirSync(path.dirname(to(name)),{recursive:true});
  fs.writeFileSync(to(name),body,"utf8");
};

async function main() {
  const card={t:2.5,q:"Who can reserve a room?",a:"Any member.",tag:"Reservations",note:"Check the limit."};
  const session={id:"07",name:"Willow",date:"2025-04-05",source:url("old/demo.mp4"),duration:12,
    audio:"track.flac",txt:"words.txt",srt:"words.srt",summary:"Room allocation",cards:[card],
    segments:[[2.5,5,card.q],[6,11,card.a]]};
  const db={reviews:[{id:"07",n:"Willow",count:1,src:"demo.mp4"}],groups:{S1:"Capacity"},
    cats:{S:["Scenarios","S","Plan room capacity"]},rows:[{...card,i:"07",k:1,g:"S1",cat:"S"}],reports:["A","B","C","D"],docs:{}};
  for(const file of ["track.flac","words.txt","words.srt","demo.mp4","list #1.csv","extra.md"])
    write("old/"+file,"synthetic fixture only");
  const links=["player.html#id=07&t=2.5","player.html#id=07","track.flac","words.txt","words.srt",
    "list%20%231.csv","extra.md",session.source,"面试检索与回听.html"].map((v,i)=>"[test"+i+"]("+(v===session.source?"":"../")+v+")");
  for(const key of ["review07","report0","report1","report2","report3"]) {
    db.docs[key]=[key,"","docs/"+key+".md"];
    write("old/docs/"+key+".md","# "+key+"\n\n"+(key==="review07"?links.join(" ")+
      " [report](report1.md) [untrusted](https://example.invalid/file.md) [outside](../../outside.md)":"[review](review07.md)"));
  }
  write("outside.md","should not be accessible");
  write("old/我的面试档案.html",'<script type="application/json" id="knowledge">'+JSON.stringify(db)+'</script>');
  write("old/library.js","window.LIBRARY="+JSON.stringify({items:[session]})+";");
  write("old/面试检索与回听.html","Local page");
  const panels=Array.from("ABCDE",id=>'<section id="panel-'+id+'" class="am-panel"><h2>Part '+id+
    '</h2><p>Capacity &amp; admission</p><ul><li><a href="player.html#id=07&amp;t=2.5">Listen</a></li></ul></section>');
  write("old/面试复练概览.html",'<button data-am="reply"></button><button data-am="remark"></button>'+
    panels.join("")+'<textarea id="am-source">Local source</textarea>');
  execFileSync(process.env.PYTHON||"python",["-m","interview_atlas","migrate",to("old"),"-o",to("new")]);
  const browser=await chromium.launch({headless:true,executablePath:process.env.ATLAS_BROWSER||undefined,
    args:["--disable-background-networking","--disable-sync","--mute-audio"]});
  try {
    const p=await browser.newPage({acceptDownloads:true}), errors=[];
    await p.route(/^https?:/,r=>{errors.push("remote request");return r.abort()});
    p.on("pageerror",e=>errors.push(e.message));
    p.setDefaultTimeout(6500);
    const open=async(hash,entry="index.html")=>{
      await p.goto(url("new/"+entry)+hash);
      await p.waitForURL(url("new/index.html")+hash);
      await p.waitForSelector("#rail a[data-mode]");
    };
    const active=async mode=>assert.equal(await p.locator('#rail [data-mode="'+mode+'"]').getAttribute("aria-current"),"page");
    await open("#review07","我的面试档案.html");
    const payload=await p.locator("#atlas").evaluate(n=>JSON.parse(n.textContent));
    const meta=payload.legacy;
    assert.equal(meta.inert,2);
    assert.equal(meta.sessionLinks,1);
    assert.equal(meta.timestamps,1);
    assert.equal(meta.overview.panels.length,5);
    assert.equal(meta.overview.source,"Local source");
    assert.deepEqual(meta.overview.panels[0].legacyKeys,["A|p|Capacity & admission","A|li|Listen"]);
    const review=p.locator("#reader");
    await review.waitFor({state:"visible"});
    assert.equal(await review.locator("a.readLink").count(),6);
    assert.equal(await review.locator("a.citation").count(),4);
    assert.equal(await review.getByRole("link",{name:"untrusted"}).count(),0);
    assert.equal(await review.getByRole("link",{name:"outside"}).count(),0);
    assert.equal(await review.getByRole("link",{name:"test5"}).evaluate(x=>x.href),url("new/legacy-original/list #1.csv"));
    assert.equal(await review.getByRole("link",{name:"test7"}).evaluate(x=>x.href),session.source);
    await review.getByRole("link",{name:"test1"}).click();
    await active("sessions");
    assert(!await p.locator("#drawer").isVisible());
    await open("#report1");
    await review.getByText("review",{exact:true}).click();
    assert.equal(await p.locator("#readerTitle").textContent(),"Willow");
    await open("#bankS/S1");
    await active("bank");
    assert.equal(await p.locator("#directoryTitle .quantity").innerText(),"1");
    await open("#id=07&t=2.5","面试检索与回听.html");
    await p.locator("#drawer").waitFor();
    await open("#id=07");
    await active("sessions");
    assert(!await p.locator("#drawer").isVisible());
    // Create bookmarks through real clicks, then use browser history and reload.
    const nav=mode=>p.locator('#rail [data-mode="'+mode+'"]').click();
    const route=hash=>p.waitForURL(url("new/index.html")+hash);
    const readMarkdown=async selector=>{
      const pending=p.waitForEvent("download");
      await p.locator(selector).click();
      return fs.readFileSync(await (await pending).path(),"utf8");
    };
    const targets=body=>Array.from(body.matchAll(/\]\(([^)]+)\)/g),m=>m[1]);
    const readerDownload="#reader .modalFoot button";
    await p.getByRole("link",{name:"人工复盘原文"}).first().click();
    await route("#review07");
    const reviewMd=await readMarkdown(readerDownload);
    assert(reviewMd.includes("](./index.html#id="));
    assert(!reviewMd.includes("](../index.html#"));
    await p.reload();
    await review.waitFor();
    assert.equal(await p.innerText("#readerTitle"),"Willow");
    await p.keyboard.press("Escape");
    await review.waitFor({state:"hidden"});
    await nav("bank");
    await route("#bank");
    const initial=await p.title();
    await p.locator('#filters select[aria-label="分类"]').selectOption("scenarios");
    await route("#bankS");
    assert.notEqual(await p.title(),initial);
    await p.locator('#filters select[aria-label="主题"]').selectOption("Capacity");
    await route("#bankS/S1");
    await p.reload();
    const topic=p.locator('#filters select[aria-label="主题"]');
    assert.equal(await topic.inputValue(),"Capacity");
    assert((await p.innerText(".categoryDescription")).includes("Plan room capacity"));
    const uid=payload.sessions[0].id;
    const replay="#id="+uid+"&t=2.5&card=0";
    const disk=fs.readFileSync(to("new/05-question-bank/scenarios.md"),"utf8");
    const downloadBank=()=>readMarkdown(".bankDownloads button");
    const downloaded=await downloadBank();
    for(const [body,page,reviewPath] of [[disk,"../index.html","../04-reviews/"+uid+".md"],
      [downloaded,"./index.html","./index.html#review07"]]){
      assert(body.includes("Plan room capacity"));
      assert.deepEqual(targets(body),[page+"#home",page+"#report0",page+"#practice",page+replay,reviewPath,page+replay]);
    }
    await p.fill("#search","reservations");
    await p.press("#search","Enter");
    assert(!/Willow|Capacity|reservations/i.test(p.url()+" "+await p.title()));
    await nav("reports");
    await route("#report");
    await p.locator(".reportTile").nth(5).click();
    await route("#report1");
    await p.goBack();
    await review.waitFor({state:"hidden"});
    await route("#report");
    await p.goBack();
    await route("#bankS/S1");
    await p.waitForFunction(()=>document.querySelector("#search").value==="reservations");
    assert.equal(await topic.inputValue(),"Capacity");
    await p.goForward();
    await p.locator(".reportTile").first().waitFor();
    await p.goForward();
    await review.waitFor();
    await route("#report1");
    await p.reload();
    await review.waitFor();
    assert((await readMarkdown(readerDownload)).includes("](./index.html#ref="));
    await p.keyboard.press("Escape");
    await route("#report");
    await p.locator(".reportTile").nth(2).click();
    await route("#analysis2");
    const heading=await p.innerText("#readerTitle");
    await p.reload();
    await review.waitFor();
    assert.equal(await p.innerText("#readerTitle"),heading);
    assert(!(await readMarkdown(readerDownload)).includes("](../index.html#"));
    await open(replay);
    await p.locator("#drawer").waitFor();
    await open("#practice");
    await active("practice");
    await open("#home");
    await active("home");
    fs.copyFileSync(to("new/index.html"),to("new/reader (1).html"));
    await p.goto(url("new/reader (1).html")+"#bankS");
    assert(targets(await downloadBank()).every(t=>t.startsWith("./reader%20%281%29.html#")));
    await p.goto(url("new/reader (1).html")+"#report0");
    assert((await readMarkdown(readerDownload)).includes("](./reader%20%281%29.html#ref="));
    await p.goto(url("new/transfer-notes.html"));
    const bookmark=await p.locator("#tool").getAttribute("href");
    assert(bookmark.startsWith("javascript:"));
    await p.goto(url("old/面试复练概览.html"));
    await p.evaluate(()=>{
      localStorage.setItem("am-reply:"+location.pathname,JSON.stringify({comments:{A:"Intent"}}));
      localStorage.setItem("am-remark:"+location.pathname,JSON.stringify([{key:"A|p|Capacity & admission",kind:"keep",note:"Precise"}]));
    });
    const saved=p.waitForEvent("download",{timeout:6500});
    await p.evaluate(href=>{
      const trigger=document.createElement("a");trigger.href=href;document.body.append(trigger);trigger.click();
    },bookmark);
    const download=await saved;
    await download.saveAs(to("notes.json"));
    const notes=JSON.parse(fs.readFileSync(to("notes.json"),"utf8"));
    assert.equal(notes.marks[0].kind,"keep");
    assert.equal(notes.comments.A,"Intent");
    await p.goto(url("new/面试复练概览.html"));
    await p.waitForURL(url("new/index.html")+"#overview");
    await p.locator(".ov input[type=file]").setInputFiles(to("notes.json"));
    await p.locator("#confirm").getByRole("button",{name:/导入|Import/}).click();
    await p.locator(".ovNote").filter({hasText:"Precise"}).first().waitFor();
    assert.deepEqual(errors,[]);
    console.log("Migrated file and report links, old bookmarks and original annotation transfer passed.");
  } finally {await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
