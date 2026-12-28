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
  // Optional parts of the legacy template. Do not copy executable SVG or old scripts.
  const widgets='<p>Cost <math data-am-tex="$x^2$"><mi>x</mi><mn>2</mn></math></p>'+
    '<pre><code><span class="am-ln">one</span><span class="am-ln">  two</span></code></pre>'+
    '<div class="am-diagram"><svg viewBox="0 0 60 30" onload="throw Error(1)">'+
    '<image href="https://example.invalid/image"/><rect width="30" height="10" fill="red"/>'+
    '<text x="1" y="8">Count</text></svg></div>'+
    '<div class="am-math-block" data-am-tex="$$z$$"><math><mi>z</mi></math></div>'+
    '<fieldset class="am-ask"><legend>Pick a gate <span data-am-tex="$x$"><math><mi>x</mi></math></span></legend>'+
    '<label><input type="radio" value="A" checked data-suggested>Blue</label>'+
    '<label><input type="radio" value="B">Green</label></fieldset>'+
    '<fieldset class="am-ask"><legend>Extras</legend><label><input type="checkbox" value="X">Mint</label></fieldset>';
  panels[0]=panels[0].replace("</section>",()=>widgets+"</section>");
  write("old/面试复练概览.html",'<button data-am="reply"></button><button data-am="remark"></button>'+
    panels.join("")+'<textarea id="am-source">Local source</textarea>');
  execFileSync(process.env.PYTHON||"python",["-m","interview_atlas","migrate",to("old"),"-o",to("new")]);
  const browser=await chromium.launch({headless:true,executablePath:process.env.ATLAS_BROWSER||undefined,
    args:["--disable-background-networking","--disable-sync","--mute-audio"]});
  try {
    const context=await browser.newContext({acceptDownloads:true,offline:true});
    const p=await context.newPage(), errors=[];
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
    assert.deepEqual(meta.overview.panels[0].legacyKeys,["A|p|Capacity & admission","A|li|Listen",
      "A|p|Cost $x^2$","A|pre|one two","A|div|$$z$$"]);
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
    // Exercise the bookmark in an inert fixture. The old diagram contains a
    // sentinel event handler which must never run in the migrated reader.
    write("bookmark/面试复练概览.html",'<button data-am="reply"></button>'+
      '<button data-am="remark"></button><section class="am-panel" id="panel-A"></section>');
    await p.goto(url("bookmark/面试复练概览.html"));
    await p.evaluate(()=>{
      localStorage.setItem("am-reply:"+location.pathname,JSON.stringify({comments:{A:"Intent"},asks:{"Pick a gate $x$":{picked:["B"],touched:true}}}));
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
    assert.deepEqual(notes.asks["Pick a gate $x$"].picked,["B"]);
    await p.goto(url("new/面试复练概览.html"));
    await p.waitForURL(url("new/index.html")+"#overview");
    await p.locator(".ov input[type=file]").setInputFiles(to("notes.json"));
    await p.locator("#confirm").getByRole("button",{name:/导入|Import/}).click();
    await p.locator(".ovNote").filter({hasText:"Precise"}).first().waitFor();
    const option=value=>p.locator('.ovChoices:visible input[value="'+value+'"]').first();
    await option("B").waitFor();
    assert(await option("B").isChecked());
    const article=p.locator(".ov article:visible").first();
    assert((await article.textContent()).includes("Cost $x^2$"));
    await p.evaluate(()=>Object.defineProperty(navigator,"clipboard",{value:{writeText:t=>window.copied=t}}));
    await article.locator(".ovCopyCode").click();
    assert.equal(await p.evaluate(()=>window.copied),"one\n  two");
    const svg=article.locator(".ovGraph svg");
    assert.equal(await svg.getAttribute("viewBox"),"0 0 60 30");
    assert.equal(await svg.locator("rect").count(),1);
    assert.equal(await svg.locator("image").count(),0);
    assert.equal(await svg.getAttribute("onload"),null);
    await article.locator(".ovGraph button").click();
    const zoom=p.locator(".ovZoom .ovStage svg");
    await p.locator(".ovZoom").getByRole("button",{name:"放大",exact:true}).click();
    assert((await zoom.evaluate(n=>n.style.transform)).includes("scale(1.25)"));
    const box=await p.locator(".ovStage").boundingBox();
    await p.mouse.move(box.x+50,box.y+40);
    await p.mouse.down();await p.mouse.move(box.x+80,box.y+50);await p.mouse.up();
    assert((await zoom.evaluate(n=>n.style.transform)).includes("30px"));
    await p.locator(".ovStage").dblclick();
    assert((await zoom.evaluate(n=>n.style.transform)).includes("scale(1)"));
    await p.keyboard.press("Escape");
    await zoom.waitFor({state:"hidden"});
    const second=await p.context().newPage();
    await second.goto(url("new/index.html")+"#overview");
    await second.locator('.ovChoices:visible input[value="X"]').first().waitFor();
    await option("A").check();
    await second.locator('.ovChoices:visible input[value="X"]').first().check();
    await second.close();
    await p.reload();
    assert(await option("X").isChecked());
    assert(await option("A").isChecked());
    await p.getByRole("button",{name:/汇总批注/}).click();
    const response=p.locator("#reader textarea");
    assert((await response.inputValue()).includes("Pick a gate $x$"));
    assert((await response.inputValue()).includes("已确认"));
    await p.locator("#reader select").selectOption("alternate");
    assert((await response.inputValue()).includes("**A**"));
    assert((await response.inputValue()).includes("确认了建议"));
    await p.keyboard.press("Escape");
    const done=p.waitForEvent("download");
    await p.getByRole("button",{name:/导出批注/}).click();
    const checkpoint=JSON.parse(fs.readFileSync(await (await done).path(),"utf8"));
    assert.deepEqual(Object.values(checkpoint.asks),[{picked:["A"],touched:true},{picked:["X"],touched:true}]);
    await option("B").check();
    await p.locator(".ov input[type=file]").setInputFiles(await (await done).path());
    await p.locator("#confirm").getByRole("button",{name:/导入|Import/}).click();
    await p.waitForFunction(()=>[...document.querySelectorAll('.ovChoices input[value="A"]')].some(n=>n.checked&&!n.disabled));
    // Changing one choice in the next edition must not block unrelated notes.
    const custom=fs.readFileSync(to("new/index.html"),"utf8").replace(/"title":\s*"Extras"/, '"title":"Revised options"');
    assert(custom.includes('"title":"Revised options"'));
    write("new/changed.html",custom);
    await p.goto(url("new/changed.html")+"#overview");
    await p.locator(".ov input[type=file]").setInputFiles(await (await done).path());
    await p.locator("#confirm").getByText(/未匹配的答案/).waitFor();
    await p.locator("#confirm").getByRole("button",{name:/导入|Import/}).click();
    assert(await option("A").isChecked());
    assert(!await option("X").isChecked());
    await p.locator(".ovNote").filter({hasText:"Precise"}).first().waitFor();
    const offline=await browser.newPage({javaScriptEnabled:false,offline:true});
    await offline.goto(url("new/index.html"));
    const board=offline.locator(".staticBoard");
    assert.equal(await board.locator("fieldset").count(),2);
    assert.equal(await board.locator("svg rect").count(),1);
    assert.equal(await board.locator("pre code").textContent(),"one\n  two");
    assert((await board.innerText()).includes("$$z$$"));
    await offline.close();
    assert.deepEqual(errors,[]);
    console.log("Migrated file and report links, old bookmarks and original annotation transfer passed.");
  } finally {await browser.close()}
}
main().catch(e=>{console.error(e);process.exitCode=1});
