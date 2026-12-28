// Kept separate from edits and downloaded HTML. Notes can contain personal excerpts.
const overview=(()=>{
  const imported=legacy.overview?.panels?.length?legacy.overview:null;
  const themes=['blueprint','shadcn','paper'],schemes=['auto','light','dark'];
  const format='interview-atlas-notes-v1',oldFormat='interview-atlas-legacy-notes-v1';
  const archiveIds=sessions.map(s=>s.id).sort().join('.');
  const storageKey='interview-atlas:notes:v1:'+location.pathname+':'+archiveIds;
  const kinds=()=>({suggestion:T('Suggestion','建议'),keep:T('Keep','保留'),question:T('Question','疑问'),concern:T('Concern','顾虑')});
  const comment=()=>T('Comment','评论');
  const tag=kind=>kind==='comment'?comment():kinds()[kind];
  const sourceLabel=origin=>origin==='original'?T('Original','历史原文'):T('Current','本次生成');
  const backupName=()=>T('Export notes JSON','导出批注 JSON');
  let source=imported?'original':'current',index=0,warning='',expanded=false,state;

  // Quote identity keeps a mark attached across insertions. Never move it to
  // different prose just because the new paragraph happens to have the same index.
  function blocks(article){
    const seen=new Map();
    return [...article.querySelectorAll('p,li,table,blockquote')].map(node=>{
      const quote=node.localName==='table'?[...node.rows].map(r=>[...r.cells].map(c=>c.textContent).join(' | ')).join('\n'):node.textContent.trim();
      const occurrence=seen.get(quote)??0;
      seen.set(quote,occurrence+1);
      return {node,quote,occurrence};
    });
  }
  function valid(ok){if(!ok)throw new Error('Invalid notes')}
  function parseBackup(data){
    valid(data.format===format&&themes.includes(data.theme)&&schemes.includes(data.scheme));
    // Allow an explicit import into an expanded archive, never an unrelated one.
    const currentIds=new Set(sessions.map(s=>s.id));
    valid(data.archiveIds===archiveIds||typeof data.archiveIds==='string'&&data.archiveIds.split('.').every(id=>currentIds.has(id)));
    valid(Array.isArray(data.notes));
    const notes=data.notes.map(({origin,panel,kind,note,quote,occurrence})=>{
      valid((origin==='current'||origin==='original'&&imported)&&Number.isInteger(panel)&&panel>=0&&panel<5);
      valid(typeof note==='string'&&typeof quote==='string'&&Number.isSafeInteger(occurrence)&&occurrence>=0);
      valid(kind==='comment'?note.trim()&&!quote:typeof kind==='string'&&Object.hasOwn(kinds(),kind)&&quote);
      return {origin,panel,kind,note,quote,occurrence};
    });
    return {format,archiveIds,theme:data.theme,scheme:data.scheme,notes};
  }
  function fromLegacy(data){
    valid(imported&&data.comments&&typeof data.comments==='object'&&!Array.isArray(data.comments)&&Array.isArray(data.marks));
    const notes=[],positions=new Map(),origin='original';
    for(const [key,note] of Object.entries(data.comments)){
      const panel=imported.panels.findIndex(p=>p.id===key);
      valid(panel!==-1&&typeof note==='string');
      if(note.trim())notes.push({origin,panel,kind:'comment',note,quote:'',occurrence:0});
    }
    imported.panels.forEach((p,panel)=>{
      const items=blocks(markdown(p.text)).filter(x=>x.node.localName!=='blockquote');
      (p.legacyKeys??[]).forEach((key,i)=>{
        if(!key||!items[i])return;
        const {quote,occurrence}=items[i];
        positions.set(key,positions.has(key)?null:{origin,panel,quote,occurrence});
      });
    });
    for(const {key,kind,note} of data.marks){
      const target=positions.get(key);
      valid(target&&kind!=='comment');
      notes.push({...target,kind,note});
    }
    return parseBackup({...state,notes});
  }
  function restore(){
    state={format,archiveIds,theme:'paper',scheme:'auto',notes:[]};
    try{
      const stored=localStorage.getItem(storageKey);
      if(stored!==null)state=parseBackup(JSON.parse(stored));
    }catch{warning='read'}
  }
  function persist(){
    if(warning==='read')return;
    try{localStorage.setItem(storageKey,JSON.stringify(state));warning=''}
    catch{warning='write'}
  }
  function storageHint(){
    if(warning)return T('Browser storage unavailable. Export notes JSON before closing.','无法读写浏览器存储。关闭前请导出批注 JSON。');
    return T('Saved in this browser for this archive. Export notes separately when moving to a new build.',
      '批注保存在本浏览器中。更换知识库版本前，请单独导出批注。');
  }

  // Escape literal card text before putting it into the shared Markdown renderer.
  const literal=value=>text(value).replace(/\s+/g,' ').replace(/[\\&*_`[\]<>#|]/g,c=>'&#'+c.codePointAt(0)+';');
  function panels(origin){
    if(origin==='original')return imported.panels;
    const featured=built.featured||practicePick(),parts=[];
    if(featured){
      parts.push('## '+literal(featured.title),literal(featured.body));
      if(featured.rewrite)parts.push('> '+literal(featured.rewrite));
      for(const link of featured.links??[]){
        const url='#id='+link.id+'&t='+secs(link.t)+(Number.isSafeInteger(link.card)?'&card='+link.card:'');
        parts.push('['+literal(link.label)+']('+url+')');
      }
    }
    const queue=all.filter(c=>selfRating(c)==='practice');
    if(queue.length){
      parts.push('## '+ratings().practice+' · '+queue.length);
      for(const c of queue)parts.push('- '+literal(c.q)+' ['+literal(c.session.name+' · '+cardPosition(c))+'](#id='+c.session.id+'&t='+c.t+')');
    }
    if(!parts.length)parts.push(T('Add a card from a transcript to get started.','请先从逐字稿补录一张题卡。'));
    const list=[{title:T('Practice next','下一题练什么'),text:parts.join('\n\n'),topic:featured?.topic}];
    for(const key of ['gaps','frequency','expression','timeline']){
      const report=built.reports?.find(r=>r.key===key);
      list.push({title:T(...reportTitles[key]),text:report?.text||T('Rebuild the archive to generate this report.','请重新构建知识库生成这份报告。')});
    }
    return list;
  }
  function compose(){
    const escape=s=>s.replace(/[\\`*_[\]<>#|!&]/g,'\\$&').replace(/\r?\n/g,'\n> ');
    const out=['# '+T('Review feedback','复练反馈')];
    for(const origin of imported?['original','current']:['current']){
      panels(origin).forEach((p,panel)=>{
        const notes=state.notes.filter(n=>n.origin===origin&&n.panel===panel);
        if(!notes.length)return;
        out.push('## '+sourceLabel(origin)+' · '+escape(p.title));
        for(const {kind,quote,note} of notes){
          if(quote)out.push('> '+escape(quote));
          out.push('**'+tag(kind)+'** '+escape(note));
        }
      });
    }
    return out.join('\n\n');
  }
  function showCopy(title,content){
    const field=named(el('textarea'),title);
    field.value=content;field.readOnly=true;field.rows=14;
    const hint=el('small');hint.setAttribute('role','status');
    const copy=btn('action',T('Copy','复制'),async()=>{
      try{await navigator.clipboard.writeText(content);hint.textContent=T('Copied','已复制')}
      catch{field.focus();field.select();hint.textContent=T('Copy the selected text manually.','请手动复制选中的文字。')}
    });
    reader.replaceChildren(heading('reader',title,'',()=>reader.close()),el('div','modalBody field',field),
      el('div','modalFoot',hint,btn('outline',T('Download Markdown','下载 Markdown'),()=>saveText('review.md',content,'text/markdown'),'download'),copy));
    reader.showModal();field.focus();field.select();
  }
  function annotate(base,existing){
    const entry=existing||{origin:source,panel:index,kind:base?'suggestion':'comment',note:'',quote:base?.quote??'',occurrence:base?.occurrence??0};
    const isComment=entry.kind==='comment',note=named(el('textarea'),isComment?comment():T('Note','备注'));
    note.value=entry.note;note.rows=5;
    const body=el('div','modalBody field');
    let kind=entry.kind;
    const update=()=>{apply.disabled=isComment&&!note.value.trim();watchChanges()};
    if(entry.quote){
      const options=dropdown(T('Annotation type','标注类型'),Object.entries(kinds()),kind,v=>{kind=v;update()});
      body.append(el('div','modalHint',entry.quote),options);
    }
    note.placeholder=isComment?T('What stood out in this panel?','对这个面板有什么看法？'):T('Optional note','添加备注（选填）');
    const apply=btn('action',T('Save','保存'),()=>{
      const saved={...entry,kind,note:note.value};
      if(existing)state.notes[state.notes.indexOf(existing)]=saved;
      else state.notes.push(saved);
      closeEditor();persist();draw(false);
    });
    const title=isComment?comment():T('Annotate paragraph','段落标注');
    body.append(note);
    editor.replaceChildren(heading('editor',title,panels(entry.origin)[entry.panel].title,dismissEditor),body,
      el('div','modalFoot',btn('outline',T('Cancel','取消'),dismissEditor),apply));
    changedForm=()=>kind!==entry.kind||note.value!==entry.note;
    note.oninput=update;update();editor.showModal();note.focus();
  }

  async function importFile(file,status){
    if(!file)return;
    try{
      const data=JSON.parse((await file.text()).replace(/^\uFEFF/,''));
      const old=data.format===oldFormat;
      const incoming=old?fromLegacy(data):parseBackup(data);
      const seen=new Set(state.notes.map(n=>JSON.stringify(n)));
      const extra=incoming.notes.filter(n=>!seen.has(JSON.stringify(n)));
      if(!status.isConnected)return;
      let changed=0;
      for(const origin of new Set(extra.map(n=>n.origin))){
        panels(origin).forEach((p,i)=>{
          const marks=extra.filter(n=>n.origin===origin&&n.panel===i&&n.quote);
          if(!marks.length)return;
          const targets=blocks(markdown(p.text));
          changed+=marks.filter(n=>!targets.some(t=>n.quote===t.quote&&n.occurrence===t.occurrence)).length;
        });
      }
      const message=T('Add '+extra.length+' new entries and load display settings. Existing notes will be kept.',
        '新增 '+extra.length+' 条批注，并载入显示设置。已有批注会保留。');
      const warning=changed?T(' '+changed+' marks no longer match the text. Their quotes will remain in Notes.',
        '其中 '+changed+' 条标注未匹配到原段落，原引文将保留在批注中。'):'';
      ask(T('Import notes?','导入批注？'),message+warning,
        T('Import','导入'),()=>{
          state={...incoming,notes:[...state.notes,...extra]};
          if(old){source='original';index=extra[0]?.panel??0}
          persist();draw();
        });
    }catch{
      status.textContent=T('Invalid notes or unmatched archive, panel or paragraph. Nothing was imported.',
        '批注格式有误，或知识库、面板、段落无法匹配。未导入任何内容。');
    }
  }
  function noteCard(entry,target){
    const remove=()=>ask(T('Delete this entry?','删除这条批注？'),entry.note||entry.quote,T('Delete','删除'),()=>{
      state.notes=state.notes.filter(n=>n!==entry);persist();draw(false);
    });
    const card=el('div','ovNote',el('strong','',tag(entry.kind)));
    card.dataset.kind=entry.kind;
    if(target)card.append(btn('ovQuote',entry.quote,()=>{target.scrollIntoView({block:'center'});target.focus({preventScroll:true})}));
    else if(entry.quote)card.append(el('p','ovQuote',entry.quote),el('small','',T('Paragraph changed','原段落有变动')));
    if(entry.note)card.append(el('p','',entry.note));
    card.append(el('div','ovTools',btn('readLink',T('Edit','编辑'),()=>annotate(null,entry),'pencil'),btn('readLink',T('Delete','删除'),remove)));
    return card;
  }
  return function overview(){
    if(!state)restore();
    const root=el('section','ov'),list=panels(source),current=list[index];
    const status=el('small','ovStatus');status.setAttribute('role','status');
    const hint=el('small','');
    function paint(){
      root.dataset.theme=state.theme;root.dataset.scheme=state.scheme;
      hint.textContent=storageHint();hint.classList.toggle('ovWarning',!!warning);
    }
    paint();
    const tools=el('div','ovTools');
    if(imported)tools.append(dropdown(T('Source','概览版本'),['original','current'].map(k=>[k,sourceLabel(k)]),source,v=>{source=v;index=0;draw()}));
    tools.append(dropdown(T('Theme','主题'),[['paper',T('Paper','纸张')],['blueprint',T('Blueprint','蓝图')],['shadcn',T('Minimal','简约')]],
      state.theme,v=>{state.theme=v;persist();paint()}),
      dropdown(T('Appearance','明暗模式'),[['auto',T('System','跟随系统')],['light',T('Light','浅色')],['dark',T('Dark','深色')]],
      state.scheme,v=>{state.scheme=v;persist();paint()}));
    const tabs=el('nav','ovTabs');
    tabs.setAttribute('aria-label',T('Panels','概览面板'));
    const entries=i=>state.notes.filter(n=>n.origin===source&&n.panel===i);
    list.forEach((p,i)=>{
      const tab=btn('',p.title,()=>{index=i;draw();page.querySelector('.ovTabs [aria-pressed=true]').focus({preventScroll:true})});
      tab.setAttribute('aria-pressed',i===index);
      tab.prepend(el('small','',String(i+1).padStart(2,'0')));
      const count=entries(i).length;
      if(count)tab.append(el('span','',String(count)));
      tabs.append(tab);
    });
    const article=markdown(current.text),panelNotes=entries(index),targets=new Map();
    for(const block of blocks(article)){
      if(!block.quote)continue;
      const {node,quote,occurrence}=block;
      const matches=panelNotes.filter(n=>n.quote===quote&&n.occurrence===occurrence);
      const add=named(btn('ovMark',matches.length?String(matches.length):'',()=>annotate(block),matches.length?null:'add'),
        T('Annotate paragraph','标注段落')+' · '+quote.slice(0,36));
      const wrap=node.localName==='table'?node.parentElement:node;
      wrap.classList.add('ovBlock');
      if(matches.length)wrap.dataset.kind=matches[0].kind;
      if(node.localName==='table')wrap.before(add);
      else wrap.append(add);
      matches.forEach(n=>targets.set(n,add));
    }
    const addComment=()=>annotate(null);
    const side=el('aside','ovAside',el('div','ovHead',el('h3','',T('Notes','批注')+' · '+panelNotes.length),
      btn('ovPrimary',T('Add comment','添加评论'),addComment,'answer')));
    if(!panelNotes.length)side.append(el('p','ovEmpty',T('Use + beside a paragraph to suggest a change, keep it, ask a question or flag a concern.',
      '点击段落旁的 +，标记建议、保留、疑问或顾虑。')));
    for(const n of panelNotes)side.append(noteCard(n,targets.get(n)));
    const reply=btn('ovPrimary',T('Review all notes','汇总批注')+' · '+state.notes.length,
      ()=>showCopy(T('Reply Markdown','回复 Markdown'),compose()),'topics');
    reply.disabled=!state.notes.length;
    const copySource=()=>showCopy(T('Source Markdown','源稿 Markdown'),source==='original'&&imported.source||
      list.map(p=>'# '+p.title+'\n\n'+p.text).join('\n\n'));
    const file=el('input');file.type='file';file.accept='.json,application/json';file.hidden=true;
    file.onchange=()=>{importFile(file.files[0],status);file.value=''};
    const extras=el('div','ovTools ovExtra',btn('readLink',T('Copy source','复制源稿'),copySource,'transcript'),
      btn('readLink',backupName(),()=>saveText('interview-atlas-notes.json',JSON.stringify(state,null,2),'application/json'),'download'),
      btn('readLink',T('Import notes JSON','导入批注 JSON'),()=>file.click()),file);
    const more=btn('readLink ovMore',T('More','更多操作'),()=>{expanded=!expanded;toggle()},'down');
    const toggle=()=>{more.setAttribute('aria-expanded',expanded);root.classList.toggle('ovExpanded',expanded)};
    toggle();
    const actions=el('div','ovTools',reply,more,extras);
    const noteJump=btn('ovJump',T('Notes','批注')+' · '+panelNotes.length,()=>side.scrollIntoView({block:'start'}),'answer');
    const reading=el('div','ovReading',el('div','ovHead',el('h2','',current.title),noteJump),article);
    if(source==='current'&&index===0&&all.length){
      const card=all.find(c=>c.topic===current.topic)||all.find(c=>selfRating(c)==='practice');
      if(card)reading.append(btn('ovPrimary',T('Practice','开始复练'),()=>startPractice(card),'practice'));
    }
    root.append(el('div','ovHead',el('h1','',sections().overview),tools),
      el('small','',snapshotLabel(source==='original')),tabs,actions,hint,status,el('div','ovBody',reading,side));
    page.append(root);
  };
})();
