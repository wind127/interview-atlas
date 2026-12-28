// Synthetic cross-tab, migration, print and no-script cases for the review board.
const assert=require("node:assert/strict");
const {execFileSync}=require("node:child_process");
const fs=require("node:fs"),os=require("node:os"),path=require("node:path");
const {pathToFileURL}=require("node:url");
const {chromium}=require("playwright");

const work=fs.mkdtempSync(path.join(os.tmpdir(),"atlas-board-states-"));
const url=name=>pathToFileURL(path.join(work,name+".html")).href+"#overview";
const panel=(id,html)=>'<section class="am-panel" id="panel-'+id+'"><h2>Panel '+id+'</h2>'+html+'</section>';
const question=(title,type="radio")=>'<fieldset class="am-ask"><legend>'+title+'</legend>'+
  ["A","B","C"].map((value,i)=>'<label><input type="'+type+'" value="'+value+'" '+
    (i?"":"checked data-suggested")+'>'+value+'</label>').join("")+'</fieldset>';
const single=question("One"),multi=question("Several","checkbox");
const para="<p>Duplicate</p>",middle="<h3>Duplicate</h3><p>Between</p>";
const repeated=para+middle+para;
const chart='<figure class="am-diagram"><svg viewBox="0 0 40 20" onload="throw Error(1)">'+
  '<text x="1" y="8">Graph</text><image href="https://example.invalid/image"/></svg></figure>';
const lists="<ul><li>outer<ol><li>inside</li></ol></li><li>after</li></ul>"+
  "<ul><li>first</li></ul>"+single+"<ul><li>last</li></ul>";
const other=panel("B","<p>Elsewhere</p>");
const first=panel("A","<p>First panel</p>"+single),second=panel("A","<p>Second panel</p>"+single);
const fixtures={
  absent:panel("A","<p>No questions</p>"),
  nested:'<title>Fallback</title><div class="am-head"><h1>Team <b>practice</b></h1></div>'+
    panel("A","<dl><dd>left"+single+"right</dd><dd>"+multi+"</dd></dl>"),
  source:panel("A",repeated)+other, moved:other+panel("A","<p>Intro</p>"+repeated),
  changed:other+panel("A","<p>Revised</p>"+middle+para), removed:panel("A",middle+para),
  nearby:panel("A",repeated.replace("Between","Revised")), more:panel("A",repeated+para),
  oldNative:panel("A",middle+para), oldKeys:panel("A",middle+para),
  layout:panel("A",lists+chart+multi), duplicate:first+second, reverse:second+first, twins:first+first,
  choices:panel("A",single+multi), changedOptions:panel("A",single.replace('value="B"','value="D"')+multi),
  comments:panel("A",para)+other+panel("C","<p>Third</p>"),
  prior:panel("A",para), delayed:panel("A",para)+other
};
execFileSync(process.env.PYTHON||"python",["-B","-X","utf8","-c",[
  "import json, sys","from pathlib import Path",
  "from interview_atlas.legacy_pages import BoardParser",
  "from interview_atlas.archive import reader_html",
  "from interview_atlas.analysis import analyze",
  "from interview_atlas.demo import demo_sessions",
  "sessions=demo_sessions()",
  "for i, s in enumerate(sessions):",
  "    s.update(id=chr(97+i)*12,revision=str(i+1)*64)",
  "insights=analyze(sessions)",
  "for name, content in json.load(sys.stdin).items():",
  "    parser=BoardParser(lambda label, href: label)",
  "    parser.feed(content)",
  "    parser.close()",
  "    legacy=dict(overview=parser.board(), reports=[], groupsByCode={})",
  "    doc=reader_html(sessions,insights,legacy)",
  "    (Path(sys.argv[1])/(name+'.html')).write_text(doc,encoding='utf8')"
].join("\n"),work],{input:JSON.stringify(fixtures)});

const ready=p=>p.locator(".ov:not([inert])").waitFor();
async function open(p,name){
  await p.goto(url(name));
  await ready(p);
}
const upload=(p,data)=>p.locator(".ov input[type=file]").setInputFiles({
  name:"notes.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(data))
});
async function preview(p,data){
  await upload(p,data);
  return p.locator("#confirm[open] .confirmText").innerText();
}
async function confirm(p){
  await p.click("#confirm .danger");
  await ready(p);
}
async function load(p,data){
  const message=await preview(p,data);
  await confirm(p);
  return message;
}
async function backup(p){
  const download=p.waitForEvent("download");
  await p.getByRole("button",{name:"导出批注 JSON"}).click();
  const result=await download;
  return JSON.parse(fs.readFileSync(await result.path(),"utf8"));
}
async function replies(p){
  await p.click(".ovBar>.ovPrimary");
  const normal=await p.inputValue("#reader textarea");
  await p.selectOption("#reader select","alternate");
  const classic=await p.inputValue("#reader textarea");
  await p.keyboard.press("Escape");
  return {normal,classic};
}
async function save(p){
  await p.click("#editor .action");
  await p.locator("#editor").waitFor({state:"hidden"});
  await ready(p);
}
async function attach(p,note,text){
  await p.locator(".ovNote").filter({hasText:note}).getByRole("button",{name:"关联"}).click();
  const destination=p.locator("#editor option").filter({hasText:text}).last();
  await p.selectOption("#editor select",await destination.getAttribute("value"));
  await save(p);
}
const legacy=(marks=[],comments={})=>({format:"interview-atlas-legacy-notes-v1",comments,
  marks:marks.map(([key,note])=>({key,kind:"keep",note}))});
const choice=(p,i,value)=>p.locator('.ovReading [name="ov-choice-'+i+'"][value="'+value+'"]');
const picks=p=>p.locator(".ovReading fieldset").evaluateAll(sets=>sets.map(s=>
  [...s.querySelectorAll("input:checked")].map(n=>n.value)));
async function reload(p){
  await p.reload();
  await ready(p);
}

async function duplicateText(p){
  await open(p,"source");
  await p.click(".ovMode");
  for(const [index,note] of [[0,"First mark"],[2,"Second mark"]]){
    await p.locator(".ovReading p>.ovMark").nth(index).click();
    await p.selectOption("#editor select","keep");
    await p.fill("#editor textarea",note);
    await save(p);
  }
  const pack=await backup(p);
  assert.deepEqual(pack.notes.map(n=>[n.tagIndex,n.tagCount]),[[0,2],[1,2]]);
  await open(p,"moved");
  await load(p,pack);
  assert.deepEqual(await p.locator(".ovReading p>.ovInline").allTextContents(),["保留 · First mark","保留 · Second mark"]);
  for(const name of ["changed","removed","nearby","more","oldNative","oldKeys"]){
    await open(p,name);
    const data=name==="oldKeys"?legacy([["A|p|Duplicate","First mark"],["A|p|Duplicate\t1","Second mark"]]):
      name==="oldNative"?{...pack,notes:pack.notes.map(({tagCount,neighbours,...rest})=>rest)}:pack;
    await load(p,data);
    await reload(p);
    assert.equal(await p.locator(".ovInline,.ovPrintMarks").count(),0,name);
    const {normal,classic}=await replies(p);
    assert.match(normal,/First mark.*Second mark/s);
    assert.doesNotMatch(classic,/First mark|Second mark/);
    if(name==="oldKeys"){
      await attach(p,"Second mark","Duplicate");
      await reload(p);
      assert.doesNotMatch((await replies(p)).classic,/First mark/);
      assert.match((await replies(p)).classic,/Second mark/);
      assert.match(await load(p,data),/新增 0 /);
    }
    if(name==="changed"){
      await attach(p,"Second mark","Duplicate");
      assert.match(await load(p,pack),/新增 0 /);
      assert.deepEqual((await backup(p)).notes.map(n=>n.note),["First mark","Second mark"]);
      assert.match((await replies(p)).classic,/Second mark/);
      assert.doesNotMatch((await replies(p)).classic,/First mark/);
    }
  }
}

async function layout(p,q,context){
  const check=async article=>{
    assert.deepEqual(await article.locator("li").evaluateAll(items=>items.map(n=>
      [n.parentElement.localName,n.firstChild.textContent])),
      [["ul","outer"],["ol","inside"],["ul","after"],["ul","first"],["ul","last"]]);
    assert.deepEqual(await article.evaluate(n=>[...n.children].map(c=>c.localName)),
      ["ul","ul","fieldset","ul","figure","fieldset"]);
    assert.equal(await article.locator("figure svg text").textContent(),"Graph");
    assert.equal(await article.locator("image,[onload]").count(),0);
  };
  await open(p,"layout");
  for(const target of [".ovReading article",".ovPrint article"])await check(p.locator(target));
  const staticPage=await context.browser().newPage({offline:true,javaScriptEnabled:false});
  await staticPage.goto(url("layout"));
  const section=staticPage.locator(".staticBoard section");
  assert.deepEqual(await section.evaluate(n=>[...n.children].map(c=>c.localName)),
    ["h2","ul","ul","fieldset","ul","figure","fieldset"]);
  assert.equal(await section.locator("ul>li>ol>li").textContent(),"inside");
  assert.equal(await section.locator("figure svg text").textContent(),"Graph");
  await staticPage.close();
  await load(p,legacy([["A|figure|Graph",""]]));
  assert.equal(await p.locator(".ovReading figure>.ovInline button").textContent(),"保留");
  await choice(p,1,"C").click();
  const {classic}=await replies(p);
  assert.match(classic,/\*\*A\*\*, \*\*C\*\* _\(原为: A\)_/);
  assert.match(classic,/\*\*A · 保留\*\* "Graph"/);
  assert.doesNotMatch(classic,/读者输入/);
  await p.locator(".ovGraph button").click();
  await p.locator(".ovZoom svg text").waitFor();
  await p.keyboard.press("Escape");
  await load(p,legacy([["A|figure|Renamed","Chart note"]]));
  await attach(p,"Chart note","Graph");
  await reload(p);
  assert.match(await p.locator(".ovPrint figure .ovPrintMarks").innerText(),/Chart note/);
  assert.match((await replies(p)).classic,/Chart note.*读者输入/s);
  assert.equal((await backup(p)).notes.length,2);
}

async function unbound(p,q){
  await open(p,"absent");
  const packet=(pick,comments)=>({...legacy([],comments),asks:{One:{picked:[pick],touched:true}}});
  await load(p,packet("A"));
  await open(q,"absent");
  await preview(p,packet("A",{A:"Outdated"}));
  await load(q,packet("B"));
  await confirm(p);
  assert.match(await p.locator(".ovStatus").innerText(),/本次未导入/);
  for(const tab of [p,q]){
    const current=await backup(tab);
    assert.deepEqual(current.asks,packet("B").asks);
    assert.deepEqual(current.notes,[]);
    await reload(tab);
    assert.deepEqual((await backup(tab)).asks,current.asks);
  }
}

async function embedded(p){
  await open(p,"nested");
  const marks=[["A|dd|left One ABC right","Outside"],["A|dd|Several ABC","Inside"]];
  await load(p,legacy(marks));
  await choice(p,0,"A").click();
  await reload(p);
  assert.equal(await p.locator(".ovReading dd>.ovInline").count(),2);
  assert.equal(await p.locator(".ovPrint dd .ovPrintMarks").count(),2);
  const {classic}=await replies(p);
  assert.match(classic,/^# Re: Team practice/);
  assert.match(classic,/确认了建议/);
  assert.match(classic,/left One ABC right.*Outside.*Several ABC.*Inside/s);
}

async function answers(p,q,context){
  await open(p,"choices");
  await open(q,"choices");
  await choice(p,0,"A").click();
  await choice(q,1,"B").click();
  const third=await context.newPage();
  await open(third,"choices");
  assert.deepEqual(await picks(third),[["A"],["A","B"]]);
  const pack=await backup(third);
  await third.close();
  const key=Object.keys(pack.asks).find(k=>k.includes("One"));
  assert.equal(Object.keys(pack.asks).length,2);
  await preview(p,{...pack,notes:[{origin:"original",panel:0,panelId:"A",kind:"comment",
    occurrence:0,quote:"",note:"Do not import"}]});
  await choice(q,0,"B").click();
  await confirm(p);
  assert.match(await p.locator(".ovStatus").innerText(),/本次未导入/);
  assert.deepEqual(await picks(p),[["B"],["A","B"]]);
  assert.deepEqual(await picks(q),await picks(p));
  const current=await backup(p);
  assert.deepEqual(current.notes,[]);
  assert.deepEqual(current.asks[key].picked,["B"]);
  for(const picked of [["Z","Y"],["Z"],["A","B"],["B","B"]]){
    const corrupted=structuredClone(pack);
    corrupted.asks[key].picked=picked;
    await upload(p,corrupted);
    await p.locator(".ovStatus").getByText(/批注格式有误/).waitFor();
    assert.deepEqual(await picks(p),[["B"],["A","B"]]);
    assert.doesNotMatch((await replies(p)).classic,/\*\*[ZY]\*\*/);
    assert.deepEqual((await backup(p)).asks,current.asks);
    await reload(p);
  }
  await open(p,"changedOptions");
  assert.match(await load(p,current),/未匹配的答案/);
  assert.deepEqual(await picks(p),[["A"],["A","B"]]);
  assert.deepEqual((await backup(p)).asks,current.asks);
  await open(p,"duplicate");
  assert.match(await load(p,current),/未匹配的答案/);
  assert.deepEqual(await picks(p),[["A"],["A"]]);
  await choice(p,0,"C").click();
  await choice(p,1,"B").click();
  await reload(p);
  assert.deepEqual(await picks(p),[["C"],["B"]]);
  assert.match((await replies(p)).classic,/1\. \[A\] One\n   → \*\*C\*\*.*2\. \[A\] One\n   → \*\*B\*\*/s);
  const distinct=await backup(p);
  assert.equal(Object.keys(distinct.asks).length,4);
  await open(p,"reverse");
  await load(p,distinct);
  assert.deepEqual(await picks(p),[["B"],["C"]]);
  await open(p,"twins");
  await choice(p,0,"B").click();
  await reload(p);
  assert.deepEqual(await picks(p),[["B"],["A"]]);
  assert.equal(Object.keys((await backup(p)).asks).length,1);
}

async function comment(p,i,value){
  await p.locator(".ovAside .ovPrimary").nth(i).click();
  await p.fill("#editor textarea",value);
  await save(p);
}
const edit=(p,title)=>p.locator(".ovNote").filter({hasText:title}).locator(".ovEdit").click();
async function comments(p,q){
  await open(p,"comments");
  await comment(p,0,"Initial A");
  await comment(p,1,"Initial B");
  await open(q,"comments");
  const conflicts=p.locator(".ovUnmatched");
  for(const id of ["A","B"]){
    await edit(p,"Initial "+id);
    await edit(q,"Initial "+id);
    await q.fill("#editor textarea","Peer "+id);
    await save(q);
    await p.fill("#editor textarea","Pending "+id);
    await p.locator("#editor [role=status]").getByText(/另一标签页/).waitFor();
    await reload(p);
    assert.match(await conflicts.last().innerText(),/未保存的评论/);
  }
  await comment(p,2,"Independent");
  assert.equal(await conflicts.count(),2);
  assert.deepEqual((await backup(p)).notes.map(n=>n.note),["Peer A","Peer B","Independent"]);
  assert.match(await p.locator(".ovStatus").innerText(),/不随批注导出/);
  await reload(p);
  assert.equal(await conflicts.count(),2);
  await conflicts.filter({hasText:"Pending A"}).getByRole("button",{name:"另存一份"}).click();
  await ready(p);
  await reload(p);
  assert.equal(await conflicts.count(),1);
  assert.match(await conflicts.innerText(),/Pending B/);
  await conflicts.getByRole("button",{name:"放弃草稿"}).click();
  await reload(p);
  assert.equal(await conflicts.count(),0);
  assert.deepEqual((await backup(p)).notes.map(n=>n.note),["Peer A","Peer B","Independent","Pending A"]);
  // Previous builds wrote one unsuffixed journal. Upgrade it in place.
  await open(p,"prior");
  await comment(p,0,"Saved");
  const data=await backup(p);
  await p.evaluate(({notes:[before],archiveIdentity})=>{
    const key="interview-atlas:pending-comment:v1:"+location.pathname+":"+JSON.stringify(archiveIdentity);
    sessionStorage.setItem(key,JSON.stringify({before,after:{...before,note:"Older journal"},discard:false}));
  },data);
  await reload(p);
  assert.equal(await p.locator(".ovNote p").innerText(),"Older journal");
}
async function delayed(p,q){
  await open(p,"delayed");
  await open(q,"delayed");
  await comment(p,0,"Initial");
  await load(p,legacy([],{B:"Anonymous"}));
  for(const original of ["","Initial","Anonymous"]){
    if(original)await edit(p,original);
    else await p.locator(".ovAside .ovPrimary").first().click();
    await q.evaluate(async()=>{
      const key=Object.keys(localStorage).find(k=>k.startsWith("interview-atlas:notes:v2:"+location.pathname+":"));
      await new Promise(resolve=>navigator.locks.request(key,()=>new Promise(release=>{
        window.release=release;
        resolve();
      })));
    });
    await p.locator("#editor textarea").evaluate((node,title)=>{
      for(let i=1;i<=5;i++){
        node.value=title+" input "+i;
        node.dispatchEvent(new Event("input",{bubbles:true}));
      }
    },original||"New");
    await p.reload();
    await q.evaluate(()=>window.release());
    await ready(p);
    assert.equal(await p.locator(".ovNote").filter({hasText:(original||"New")+" input 5"}).count(),1);
  }
  assert.deepEqual((await backup(p)).notes.map(n=>n.note),["Initial input 5","Anonymous input 5","New input 5"]);
}

async function check(){
  const browser=await chromium.launch({headless:true,executablePath:process.env.ATLAS_BROWSER||undefined,
    args:["--disable-background-networking","--disable-sync","--mute-audio"]});
  try{
    const errors=[];
    const context=await browser.newContext({acceptDownloads:true,offline:true,viewport:{width:1500,height:900}});
    await context.route(/^https?:/,route=>{errors.push("External request");return route.abort()});
    context.setDefaultTimeout(10000);
    context.on("page",p=>{
      p.on("pageerror",e=>errors.push(e.message));
      p.on("dialog",async dialog=>{
        if(dialog.type()!=="beforeunload")errors.push(dialog.type());
        await dialog.accept();
      });
    });
    const p=await context.newPage(),q=await context.newPage();
    for(const run of [unbound,embedded,duplicateText,layout,answers,comments,delayed]){
      await run(p,q,context);
      console.log("Passed board",run.name);
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close()}
}
check().catch(error=>{console.error(error);process.exitCode=1});
