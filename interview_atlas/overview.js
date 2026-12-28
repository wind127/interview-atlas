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
  const unmatchedTitle=()=>T('Unmatched legacy notes','未匹配的旧版批注');
  let source=imported?'original':'current',index=0,warning='',expanded=false,showAll=false,state;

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
  function legacyEntry(key,kind,note){
    valid(typeof key==='string'&&key.trim()&&typeof note==='string');
    valid(kind==='comment'?note.trim():typeof kind==='string'&&Object.hasOwn(kinds(),kind));
    return {key,kind,note};
  }
  function parseBackup(data){
    valid(data.format===format&&themes.includes(data.theme)&&schemes.includes(data.scheme));
    // Allow an explicit import into an expanded archive, never an unrelated one.
    const currentIds=new Set(sessions.map(s=>s.id));
    valid(data.archiveIds===archiveIds||typeof data.archiveIds==='string'&&data.archiveIds.split('.').every(id=>currentIds.has(id)));
    valid(Array.isArray(data.notes));
    const notes=data.notes.map(({origin,panel,kind,note,quote,occurrence,legacyKey})=>{
      valid((origin==='current'||origin==='original'&&imported)&&Number.isInteger(panel)&&panel>=0&&panel<(origin==='original'?imported.panels.length:5));
      valid(typeof note==='string'&&typeof quote==='string'&&Number.isSafeInteger(occurrence)&&occurrence>=0);
      valid(kind==='comment'?note.trim()&&!quote:typeof kind==='string'&&Object.hasOwn(kinds(),kind)&&quote);
      const entry={origin,panel,kind,note,quote,occurrence};
      if(legacyKey!==undefined)entry.legacyKey=legacyEntry(legacyKey,kind,note).key;
      return entry;
    });
    const unmatched=data.unmatched===undefined?[]:data.unmatched;
    valid(Array.isArray(unmatched)&&(!unmatched.length||imported));
    return {format,archiveIds,theme:data.theme,scheme:data.scheme,notes,
      unmatched:unmatched.map(({key,kind,note})=>legacyEntry(key,kind,note))};
  }
  function fromLegacy(data){
    valid(imported&&data.comments&&typeof data.comments==='object'&&!Array.isArray(data.comments)&&Array.isArray(data.marks));
    const notes=[],unmatched=[],positions=new Map(),origin='original';
    for(const [key,note] of Object.entries(data.comments)){
      valid(key.trim()&&typeof note==='string');
      if(!note.trim())continue;
      const candidates=imported.panels.filter(p=>p.id===key);
      if(candidates.length!==1)unmatched.push(legacyEntry(key,'comment',note));
      else notes.push({origin,panel:imported.panels.indexOf(candidates[0]),kind:'comment',note,quote:'',occurrence:0});
    }
    imported.panels.forEach((p,panel)=>{
      const items=blocks(markdown(p.text)),keys=p.legacyKeys??[];
      // The old key encodes the tag, first 80 UTF-16 units and occurrence.
      // Reconstruct it from rendered text so an omitted block cannot shift
      // subsequent marks. If the occurrence count changed, keep them detached.
      const groups=new Map(),counts=new Map();
      for(const {node,quote,occurrence} of items){
        const raw=node.localName==='table'?[...node.rows].flatMap(r=>[...r.cells].map(c=>c.textContent)).join(' '):quote;
        const prefix=raw.replace(/\u2060/g,'').trim().replace(/\s+/g,' ').slice(0,80).replace(/[\ud800-\udbff]$/,'');
        const base=p.id+'|'+node.localName+'|'+prefix;
        if(!groups.has(base))groups.set(base,[]);
        groups.get(base).push({quote,occurrence});
      }
      for(const key of keys){
        const base=key?.split('\t')[0];
        counts.set(base,(counts.get(base)||0)+1);
      }
      keys.forEach((key,i)=>{
        if(!key)return;
        const [base,n='0']=key.split('\t'),group=groups.get(base);
        // Older opaque IDs are positional only when every block is accounted for.
        const item=base.includes('|')?(group?.length===counts.get(base)&&group[n]):(items.length===keys.length&&items[i]);
        positions.set(key,!item?.quote||positions.has(key)?null:{origin,panel,quote:item.quote,occurrence:item.occurrence});
      });
    });
    for(const {key,kind,note} of data.marks){
      const target=positions.get(key);
      valid(kind!=='comment');
      const entry=legacyEntry(key,kind,note);
      if(target)notes.push({...target,kind,note});
      else unmatched.push(entry);
    }
    return parseBackup({...state,notes,unmatched});
  }
  function restore(){
    state={format,archiveIds,theme:'paper',scheme:'auto',notes:[],unmatched:[]};
    try{
      const stored=localStorage.getItem(storageKey);
      if(stored!==null)state=parseBackup(JSON.parse(stored));
    }catch{warning='read'}
  }
  function persist(value=state){
    if(warning==='read')return;
    try{localStorage.setItem(storageKey,JSON.stringify(value));warning=''}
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
    if(state.unmatched.length){
      out.push('## '+unmatchedTitle());
      for(const {key,kind,note} of state.unmatched)out.push('> '+escape(key)+'\n\n**'+tag(kind)+'** '+escape(note));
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
  function annotate(base,existing,panel=index){
    const entry=existing||{origin:source,panel,kind:base?'suggestion':'comment',note:'',quote:base?.quote??'',occurrence:base?.occurrence??0};
    const isComment=entry.kind==='comment',note=named(el('textarea'),isComment?comment():T('Note','备注'));
    note.value=entry.note;note.rows=5;
    const body=el('div','modalBody field');
    let kind=entry.kind;
    const preview=()=>{
      const saved={...entry,kind,note:note.value};
      return existing?state.notes.map(n=>n===existing?saved:n):[...state.notes,saved];
    };
    const hint=el('small');hint.setAttribute('role','status');
    function update(){
      apply.disabled=isComment&&!note.value.trim();
      // Keep the pre-edit state in memory for Cancel. Each keystroke replaces
      // the same slot in storage, so a reload sees exactly one comment.
      if(isComment){
        persist(apply.disabled?state:{...state,notes:preview()});
        hint.textContent=warning?storageHint():T('Saved automatically in this browser.','已在本浏览器自动保存。');
        if(!warning)return;
      }
      watchChanges();
    }
    if(entry.quote){
      const options=dropdown(T('Annotation type','标注类型'),Object.entries(kinds()),kind,v=>{kind=v;update()});
      body.append(el('div','modalHint',entry.quote),options);
    }
    note.placeholder=isComment?T('What stood out in this panel?','对这个面板有什么看法？'):T('Optional note','添加备注（选填）');
    const apply=btn('action',T('Save','保存'),()=>{
      state.notes=preview();
      closeEditor();persist();draw(false);
    });
    const title=isComment?comment():T('Annotate paragraph','段落标注');
    body.append(note);
    if(isComment){
      body.append(hint);
      // A reload can start before the asynchronous dialog close event.
      rollbackEdit=()=>persist();
    }
    editor.replaceChildren(heading('editor',title,panels(entry.origin)[entry.panel].title,dismissEditor),body,
      el('div','modalFoot',btn('outline',T('Cancel','取消'),dismissEditor),apply));
    changedForm=()=>kind!==entry.kind||note.value!==entry.note;
    apply.disabled=isComment&&!note.value.trim();
    note.oninput=update;editor.showModal();note.focus();
  }

  async function importFile(file,status){
    if(!file)return;
    try{
      const data=JSON.parse((await file.text()).replace(/^\uFEFF/,''));
      const old=data.format===oldFormat;
      const incoming=old?fromLegacy(data):parseBackup(data);
      const seen=new Set();
      function fresh(n){
        const key=JSON.stringify(n);
        if(seen.has(key))return false;
        seen.add(key);return true;
      }
      for(const n of [...state.notes,...incoming.notes]){
        if(n.legacyKey)fresh(legacyEntry(n.legacyKey,n.kind,n.note));
      }
      // An attachment can arrive before or after the old backup. Retire only
      // the matching key, kind and text, preserving alternate comments.
      state.notes.forEach(fresh);
      const retained=state.unmatched.filter(fresh);
      const extra=incoming.notes.filter(fresh),unmatched=incoming.unmatched.filter(fresh);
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
      const count=extra.length+unmatched.length;
      const message=T('Add '+count+' new entries and load display settings. Existing notes will be kept.',
        '新增 '+count+' 条批注，并载入显示设置。已有批注会保留。');
      const missing=unmatched.length?T(' '+unmatched.length+' unmatched entries will be kept separately for review.',
        '其中 '+unmatched.length+' 条无法匹配，将单独保留，供核对后重新关联。'):'';
      const warning=changed?T(' '+changed+' marks no longer match the text. Their quotes will remain in Notes.',
        '其中 '+changed+' 条标注未匹配到原段落，原引文将保留在批注中。'):'';
      ask(T('Import notes?','导入批注？'),message+warning+missing,
        T('Import','导入'),()=>{
          state={...incoming,notes:[...state.notes,...extra],unmatched:[...retained,...unmatched]};
          if(old){source='original';index=extra[0]?.panel??0}
          persist();draw();
        });
    }catch{
      status.textContent=T('Invalid notes or incompatible archive. Nothing was imported.',
        '批注格式有误或知识库不匹配。未导入任何内容。');
    }
  }
  function unmatchedNotes(){
    const area=el('section','ovUnmatched',el('h3','',unmatchedTitle()+' · '+state.unmatched.length),
      el('small','',T('These entries are included in exports. Select a destination to attach one.',
        '以下批注会随 JSON 和汇总一同导出。核对原标识后可手动关联。')));
    for(const entry of state.unmatched){
      const {key,kind,note}=entry;
      const card=el('div','ovNote',el('strong','',tag(kind)),el('p','ovQuote',key),el('p','',note));
      card.dataset.kind=kind;
      card.append(btn('readLink',T('Attach','关联'),()=>{
        const choices=[],labels=[['',T('Choose a destination','选择关联位置')]];
        imported.panels.forEach((p,panel)=>{
          const targets=kind==='comment'?[{quote:'',occurrence:0}]:blocks(markdown(p.text)).filter(b=>b.quote);
          targets.forEach(({quote,occurrence},i)=>{
            labels.push([String(choices.length),p.title+(quote?' · '+(i+1)+' · '+quote:'')]);
            choices.push({origin:'original',panel,kind,note,quote,occurrence,legacyKey:key});
          });
        });
        let choice;
        const select=dropdown(T('Destination','关联位置'),labels,'',v=>{choice=choices[v];apply.disabled=!choice});
        const apply=btn('action',T('Attach','关联'),()=>{
          state.unmatched=state.unmatched.filter(n=>n!==entry);
          state.notes.push(choice);
          source='original';index=choice.panel;closeEditor();persist();draw();
        });
        apply.disabled=true;
        editor.replaceChildren(heading('editor',tag(kind),key,closeEditor),el('div','modalBody field',el('p','',note),select),
          el('div','modalFoot',btn('outline',T('Cancel','取消'),closeEditor),apply));
        editor.showModal();
      }));
      area.append(card);
    }
    return area;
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
    const root=el('section','ov'),list=panels(source);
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
      const tab=btn('',p.title,()=>{index=i;showAll=false;draw();page.querySelector('.ovTabs [aria-pressed=true]').focus({preventScroll:true})});
      tab.setAttribute('aria-pressed',!showAll&&i===index);
      tab.prepend(el('small','',String(i+1).padStart(2,'0')));
      const count=entries(i).length;
      if(count)tab.append(el('span','',String(count)));
      tabs.append(tab);
    });
    const total=state.notes.length+state.unmatched.length;
    const reply=btn('ovPrimary',T('Review all notes','汇总批注')+' · '+total,
      ()=>showCopy(T('Reply Markdown','回复 Markdown'),compose()),'topics');
    reply.disabled=!total;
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
    const layout=btn('readLink',showAll?T('Single panel','单个面板'):T('All panels','全部面板'),()=>{showAll=!showAll;draw()});
    const actions=el('div','ovTools',layout,btn('readLink',T('Print all','打印全部'),()=>window.print()),reply,more,extras);
    root.append(el('div','ovHead',el('h1','',sections().overview),tools),
      el('small','',snapshotLabel(source==='original')),tabs,actions,hint,status);
    if(state.unmatched.length)root.append(unmatchedNotes());
    const board=el('div',showAll?'ovAll':'');
    // The print copy is built only from panel source. Never clone personal
    // comments, marks, modal contents or interactive controls into it.
    const print=el('section','ovPrint',el('h1','',sections().overview),el('small','',snapshotLabel(source==='original')));
    list.forEach((p,i)=>{
      const article=markdown(p.text);
      for(const link of article.querySelectorAll('button,a'))link.replaceWith(link.textContent);
      print.append(el('h2','',p.title),article);
      if(showAll||i===index)board.append(panelBody(p,i,entries(i)));
    });
    root.append(board);
    page.append(root,print);
  };
  function panelBody(current,panel,panelNotes){
    const article=markdown(current.text),targets=new Map();
    for(const block of blocks(article)){
      if(!block.quote)continue;
      const {node,quote,occurrence}=block;
      const matches=panelNotes.filter(n=>n.quote===quote&&n.occurrence===occurrence);
      const add=named(btn('ovMark',matches.length?String(matches.length):'',()=>annotate(block,null,panel),matches.length?null:'add'),
        T('Annotate paragraph','标注段落')+' · '+quote.slice(0,36));
      const wrap=node.localName==='table'?node.parentElement:node;
      wrap.classList.add('ovBlock');
      wrap.onclick=event=>{
        if(event.target.closest('button,a,input,select,textarea')||!window.getSelection().isCollapsed)return;
        annotate(block,matches[0],panel);
      };
      if(matches.length)wrap.dataset.kind=matches[0].kind;
      if(node.localName==='table')wrap.before(add);
      else wrap.append(add);
      const inline=el('span','ovInline');
      for(const n of matches){
        const edit=btn('',tag(n.kind)+(n.note?' · '+n.note:''),()=>annotate(null,n));
        edit.dataset.kind=n.kind;inline.append(edit);targets.set(n,edit);
      }
      if(matches.length){
        if(node.localName==='table')wrap.after(inline);
        else wrap.append(inline);
      }
    }
    const addComment=()=>annotate(null,null,panel);
    const side=el('aside','ovAside',el('div','ovHead',el('h3','',T('Notes','批注')+' · '+panelNotes.length),
      btn('ovPrimary',T('Add comment','添加评论'),addComment,'answer')));
    if(!panelNotes.length)side.append(el('p','ovEmpty',T('Click a paragraph to annotate it. Use + to add another note.',
      '点击段落即可添加或编辑标注。点击 + 追加一条。')));
    for(const n of panelNotes)side.append(noteCard(n,targets.get(n)));
    const noteJump=btn('ovJump',T('Notes','批注')+' · '+panelNotes.length,()=>side.scrollIntoView({block:'start'}),'answer');
    const reading=el('div','ovReading',el('div','ovHead',el('h2','',current.title),noteJump),article);
    if(source==='current'&&panel===0&&all.length){
      const card=all.find(c=>c.topic===current.topic)||all.find(c=>selfRating(c)==='practice');
      if(card)reading.append(btn('ovPrimary',T('Practice','开始复练'),()=>startPractice(card),'practice'));
    }
    return el('section','ovBody',reading,side);
  }
})();
