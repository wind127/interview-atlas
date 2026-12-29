// Interactive controls use the imported data model only. Never insert archived HTML.
// Keep surrounding prose out of portable keys. These are matching hints only.
function overviewFingerprint(text){
  let a=0x811c9dc5,b=0;
  for(let i=0;i<text.length;i++){
    a=Math.imul(a^text.charCodeAt(i),16777619);
    b=Math.imul(b,31)+text.charCodeAt(i)|0;
  }
  return [text.length,a,b].join('.');
}
const boardWidgets=(()=>{
  const panels=legacy.overview?.panels||[],questions=[];
  const archive=librarySessions.map(s=>[s.id,s.raw.revision]).sort(([a],[b])=>a.localeCompare(b));
  const storageKey='interview-atlas:answers:v1:'+location.pathname+':'+JSON.stringify(archive);
  const saved=new Map(),copies=new Map();
  for(const panel of panels){
    const occurrences=new Map();
    const duplicate=panels.some(other=>other!==panel&&other.id===panel.id);
    // Retain the v1 key for unique boards. Distinguish reused IDs by their
    // content, then by occurrence among genuinely identical copies only.
    const identity=duplicate&&overviewFingerprint(JSON.stringify([panel.id,panel.title,panel.text,panel.widgets]));
    const copy=copies.get(identity)||0;
    if(duplicate)copies.set(identity,copy+1);
    for(const widget of panel.widgets||[]){
      if(widget.kind!=='question')continue;
      const q=widget.data;
      const id=JSON.stringify([panel.id,q.title,q.options.map(o=>[o.value,o.multiple]).sort()]);
      const n=occurrences.get(id)||0;
      occurrences.set(id,n+1);
      const oldKey=JSON.stringify([id,n]);
      const key=duplicate?JSON.stringify([id,n,identity,copy]):oldKey;
      questions.push({panel,q,key,oldKey});
    }
  }
  function accept(q,state){
    const picked=state?.picked;
    return Array.isArray(picked)&&typeof state.touched==='boolean'&&new Set(picked).size===picked.length
      &&(picked.length<=1||q.options.every(o=>o.multiple))
      &&picked.every(value=>q.options.some(o=>o.value===value));
  }
  function decode(data){
    if(!data||typeof data!=='object'||Array.isArray(data))return null;
    const entries=new Map();
    for(const [name,state] of Object.entries(data)){
      const exact=questions.find(item=>item.key===name);
      const matches=exact?[exact]:questions.filter(item=>item.q.title===name);
      if(!Array.isArray(state?.picked)||!state.picked.every(x=>typeof x==='string')||
          typeof state.touched!=='boolean')return null;
      // Never let a malformed native value fall back to its live key.
      if(exact&&!accept(exact.q,state))return null;
      // A renamed question must not invalidate unrelated notes. Keep the
      // original key until a board with the matching choices is available.
      const key=matches.length===1&&accept(matches[0].q,state)?matches[0].key:name;
      if(entries.has(key))return null;
      entries.set(key,{picked:state.picked,touched:state.touched});
    }
    return entries;
  }
  const dirty=new Set(),prefix=storageKey+':';
  // Separate keys prevent a stale tab answering another question from
  // overwriting choices already made here. Read back before each export.
  function refresh(){
    if(!legacy.overview)return;
    try{
      const exact=new Set();
      for(const {key,q,oldKey} of questions){
        if(oldKey!==key&&!dirty.has(oldKey)){
          const old=JSON.parse(localStorage.getItem(prefix+oldKey)||'null');
          if(accept(q,old)){saved.set(oldKey,old);exact.add(oldKey)}
        }
        if(dirty.has(key))continue;
        const state=JSON.parse(localStorage.getItem(prefix+key)||'null');
        if(accept(q,state)){saved.set(key,state);exact.add(key)}
      }
      // Another tab can update even an unbound answer while an import
      // preview is open. Only pending writes and valid per-question slots win.
      for(const [key,value] of decode(JSON.parse(localStorage.getItem(storageKey)||'{}'))||[]){
        if(!dirty.has(key)&&!exact.has(key))saved.set(key,value);
      }
    }catch{}
  }
  refresh();
  if(questions.length)window.addEventListener('storage',event=>{
    if(!event.key?.startsWith(prefix))return;
    refresh();
    const i=questions.findIndex(item=>prefix+item.key===event.key);
    if(i<0)return;
    const {picked}=selected(questions[i]);
    for(const suffix of ['','-print']){
      for(const input of document.getElementsByName('ov-choice-'+i+suffix))input.checked=picked.includes(input.value);
    }
  });
  function unmatched(data){
    return [...decode(data).keys()].filter(key=>!questions.some(item=>item.key===key)).length;
  }
  function save(key,value){
    dirty.add(key);saved.set(key,value);
    try{
      if(questions.some(item=>item.key===key)){
        localStorage.setItem(prefix+key,JSON.stringify(value));
      }else{
        const prior=JSON.parse(localStorage.getItem(storageKey)||'{}');
        localStorage.setItem(storageKey,JSON.stringify({...prior,[key]:value}));
      }
      dirty.delete(key);return true;
    }catch{return false}
  }
  function restore(data){
    const incoming=decode(data);
    if(!incoming)return;
    for(const [key,value] of incoming)save(key,value);
  }
  const selected=({key,q})=>saved.get(key)??{picked:q.options.filter(o=>o.selected).map(o=>o.value),touched:false};
  function choices(item,print,changed){
    const {q,key}=item,state=selected(item);
    const set=el('fieldset','ovChoices',el('legend','',q.title));
    set.dataset.ovInteractive='';
    const inputs=[];
    const status=el('small');
    for(const option of q.options){
      const input=el('input');
      input.type=option.multiple?'checkbox':'radio';
      input.name='ov-choice-'+questions.indexOf(item)+(print?'-print':'');
      input.value=option.value;input.checked=state.picked.includes(option.value);input.disabled=print;
      inputs.push(input);
      const label=el('label','',input,option.label);
      if(option.suggested)label.append(el('small','',T('Suggested','建议')));
      set.append(label);
      input.onclick=()=>{
        const picked=inputs.filter(n=>n.checked).map(n=>n.value);
        const written=save(key,{picked,touched:true});
        for(const copy of document.getElementsByName(input.name+'-print'))copy.checked=picked.includes(copy.value);
        status.textContent=written?'':T('Memory only. Export a backup.','仅本页保存，请导出备份。');
        changed();
      };
    }
    set.append(status);
    return set;
  }
  function lines(classic=false){
    refresh();
    if(!questions.length)return [];
    const safe=text=>text.replace(/([\\*_[\]<>#!|&`])/g,'\\$1').replace(/\s+/g,' ');
    const out=['## '+T('Decisions',classic?'决定':'选择题')];
    questions.forEach((item,i)=>{
      const {panel,q}=item,{picked,touched}=selected(item);
      const suggested=q.options.filter(o=>o.suggested).map(o=>o.value);
      const same=suggested.length===picked.length&&suggested.every(v=>picked.includes(v));
      const why=same?(touched?T('Confirmed',classic?'确认了建议':'已确认'):
        T('Unchanged',classic?'未作答，保留建议':'未改动')):
        (classic?T('Was: ','原为: '):T('Suggested ','原建议 '))+(suggested.map(safe).join(', ')||'—');
      out.push((i+1)+'. ['+safe(panel.id)+'] '+safe(q.title),
        '   → **'+(picked.map(safe).join(classic?'**, **':', ')||'—')+'** _('+why+')_');
    });
    return out;
  }
  function drawing(model){
    if(typeof model==='string')return document.createTextNode(model);
    const n=document.createElementNS('http://www.w3.org/2000/svg',model.tag);
    for(const [key,value] of Object.entries(model.attrs))n.setAttribute(key,value);
    for(const child of model.children)n.append(drawing(child));
    return n;
  }
  function expand(data,title){
    const popup=el('dialog','ovZoom'),stage=el('div','ovStage'),graph=drawing(data);
    popup.setAttribute('aria-label',title);
    let scale=1,x=0,y=0,start;
    const paint=()=>{graph.style.transform='translate('+x+'px,'+y+'px) scale('+scale+')'};
    const zoom=(factor,dx=0,dy=0)=>{
      const next=Math.min(12,Math.max(.25,scale*factor));
      x=dx-(dx-x)*next/scale;y=dy-(dy-y)*next/scale;scale=next;paint();
    };
    const reset=()=>{x=y=0;scale=1;paint()};
    stage.ondblclick=reset;
    stage.onwheel=e=>{
      e.preventDefault();const r=stage.getBoundingClientRect();
      zoom(e.deltaY>0?.8:1.25,e.clientX-r.left-r.width/2,e.clientY-r.top-r.height/2);
    };
    stage.onpointerdown=e=>{
      start=[e.clientX-x,e.clientY-y];stage.setPointerCapture(e.pointerId);
    };
    stage.onpointermove=e=>{
      if(start&&stage.hasPointerCapture(e.pointerId)){x=e.clientX-start[0];y=e.clientY-start[1];paint()}
    };
    stage.onlostpointercapture=()=>{start=null};
    stage.append(graph);
    const controls=el('div','actions',el('strong','',title),
      btn('outline',T('Zoom out','缩小'),()=>zoom(.8)),
      btn('outline',T('Zoom in','放大'),()=>zoom(1.25)),
      btn('outline',T('Reset','复位'),reset),
      btn('action',T('Close','关闭'),()=>popup.close()));
    popup.append(controls,stage);
    popup.onclose=()=>popup.remove();
    popup.onclick=e=>{if(e.target===popup)popup.close()};
    document.body.append(popup);popup.showModal();
  }
  function setup(article,panel,print,changed){
    if(!print)for(const pre of article.querySelectorAll('pre[data-ov-block]')){
      const code=pre.querySelector('code');
      if(!code)continue;
      const button=btn('outline ovCopyCode',T('Copy code','复制代码'),async()=>{
        try{
          await navigator.clipboard.writeText(code.textContent);
          button.textContent=T('Copied','已复制');
        }catch{
          const range=document.createRange();range.selectNodeContents(code);
          const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
          button.textContent=T('Selected. Press Ctrl+C','已选中，请按 Ctrl+C');
        }
      });
      pre.before(button);
    }
    for(const [index,{kind,before,data,inline}] of (panel.widgets||[]).entries()){
      const slot=inline&&article.querySelector('[data-ov-widget="'+index+'"]');
      let n;
      if(kind==='question'){
        n=choices(questions.find(v=>v.q===data),print,changed);
        if(slot){slot.replaceWith(n);continue}
      }else if(kind==='diagram'){
        n=slot||el('figure','ovGraph',drawing(data));
        if(slot)slot.classList.add('ovGraph');
        if(!print)n.append(btn('outline',T('Expand diagram','放大图表'),()=>expand(data,panel.title)));
        if(slot)continue;
      }else continue;
      let anchor=article.querySelector('[data-ov-block="'+before+'"]');
      while(anchor&&anchor.parentNode!==article)anchor=anchor.parentNode;
      article.insertBefore(n,anchor);
    }
  }
  return {setup,lines,restore,unmatched,drawing,validate:data=>!!decode(data),
    backup:()=>{refresh();return saved.size?Object.fromEntries(saved):undefined}};
})();
const {setup:setupOverviewExtras,lines:overviewAnswerLines,validate:validateOverviewAnswers,
  restore:importOverviewAnswers,unmatched:unmatchedOverviewAnswers,backup:exportOverviewAnswers}=boardWidgets;
