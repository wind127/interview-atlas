// Kept separate from edits and downloaded HTML. Notes can contain personal excerpts.
const overview=(()=>{
  const imported=legacy.overview?.panels?.length?legacy.overview:null;
  const themes=['blueprint','shadcn','paper'],schemes=['auto','light','dark'];
  const format='interview-atlas-notes-v1',oldFormat='interview-atlas-legacy-notes-v1';
  const keys=librarySessions.map(s=>s.id).sort(),archiveIds=keys.join('.');
  // Legacy imports can reuse session numbers. A revision identifies the source
  // material and survives card edits. Never restore solely by filename/number.
  const archiveIdentity=Object.fromEntries(librarySessions.map(s=>[s.id,s.raw.revision||'']).sort(([a],[b])=>a.localeCompare(b)));
  const oldKey='interview-atlas:notes:v1:'+location.pathname+':'+archiveIds;
  const scope=location.pathname+':'+JSON.stringify(archiveIdentity);
  const storageKey='interview-atlas:notes:v2:'+scope,prefsKey='interview-atlas:display:v1:'+scope;
  const draftKey='interview-atlas:pending-comment:v1:'+scope;
  const detachedDrafts=new Map();
  let recovering=false;
  const kinds=()=>({suggestion:T('Suggestion','建议'),keep:T('Keep','保留'),question:T('Question','疑问'),concern:T('Concern','关注')});
  const comment=()=>T('Comment','评论');
  const tag=kind=>kind==='comment'?comment():kinds()[kind];
  const sourceLabel=origin=>origin==='original'?T('Original','历史原文'):T('Current','本次生成');
  const backupName=()=>T('Export notes JSON','导出批注 JSON');
  const unmatchedTitle=()=>T('Unmatched legacy notes','未匹配的旧版批注');
  const detachedTitle=()=>T('Unmatched notes · check the original panel or quote','未匹配的批注 · 请核对原面板或引文');
  const template=!!imported?.panels.some(p=>p.legacyBlocks);
  const initialTheme=themes.includes(imported?.theme)?imported.theme:'paper';
  const initialScheme=schemes.includes(imported?.mode)?imported.mode:'light';
  let source=imported?'original':'current',index=0,warning='',expanded=false,showAll=!!imported,state,previous;

  // Only a unique panel ID establishes ownership. Keep an old ordinal for
  // review, even when its panel was removed or another panel took its place.
  const panelIds=new Map();
  imported?.panels.forEach(({id},i)=>{
    if(id?.trim())panelIds.set(id,panelIds.has(id)?null:i);
  });
  const located=n=>n.origin==='current'||panelIds.get(n.panelId)===n.panel;
  const panelRef=(origin,panel)=>origin==='original'?{panel,panelId:imported.panels[panel].id}:{panel};
  function restorePanel(origin,panel,panelId){
    valid(Number.isSafeInteger(panel)&&panel>=0);
    if(origin==='current')valid(panel<5&&panelId===undefined);
    if(panelId===undefined)return {panel};
    valid(typeof panelId==='string'&&panelId.trim());
    return {panel:panelIds.get(panelId)??panel,panelId};
  }
  function panelLabel(n){
    if(!located(n))return n.panelId||T('Old position ','原面板序号 ')+(n.panel+1);
    const p=panels(n.origin)[n.panel];
    return (p.id?p.id+' · ':'')+p.title;
  }
  // Render a migrated block according to its original tag. Running an
  // ordinary paragraph such as "1. ..." through Markdown would turn it into
  // a list item and break the original board's annotation key.
  function articleFor(panel){
    if(!panel.legacyBlocks)return markdown(panel.text);
    const article=el('article','prose');
    const breaks=new Set((panel.widgets||[]).filter(w=>!w.inline).map(w=>w.before));
    function append(parent,i){
      const {tag,text,code,parts,ordered,listId}=panel.legacyBlocks[i];
      let node;
      if(tag==='table'){
        const table=markdown(text);
        node=table.querySelector('table');
        parent.append(...table.childNodes);
      }else{
        if(tag==='li'){
          const list=ordered?'ol':'ul';
          const last=parent.lastChild;
          if(last?.localName!==list||last.dataset.ovList!==String(listId)||breaks.has(i)){
            const group=el(list);
            group.dataset.ovList=listId;
            parent.append(group);
          }
          parent=parent.lastElementChild;
        }
        const allowed=['li','h1','h2','h3','h4','h5','h6','blockquote','dt','dd','figure','div'];
        node=tag==='pre'?el('pre','',el('code','',code??text)):el(allowed.includes(tag)?tag:'p');
        if(parts){
          for(const part of parts){
            if(typeof part==='number')append(node,part);
            else if(part&&typeof part==='object'){
              const slot=el('span');
              slot.dataset.ovWidget=part.widget;
              const widget=panel.widgets[part.widget];
              if(widget.kind==='diagram')slot.append(boardWidgets.drawing(widget.data));
              node.append(slot);
            }
            else if(part)appendProse(node,part);
          }
        }else if(tag!=='pre')appendProse(node,tag==='li'?text.replace(/^(-|\d+\.)\s+/,''):text);
        parent.append(node);
      }
      if(node){
        node.dataset.ovBlock=i;
        // Keep existing quotes stable. A fieldset-only parent has no text
        // until controls mount, so use the original visible label as its quote.
        if(parts&&!node.textContent.trim())node.dataset.ovQuote=panel.legacyBlocks[i].raw||'';
      }
    }
    panel.legacyBlocks.forEach((b,i)=>{if(!b.nested)append(article,i)});
    return article;
  }
  // Quote identity keeps a mark attached across insertions. Never move it to
  // different prose just because the new paragraph happens to have the same index.
  function blocks(article){
    const seen=new Map(),byType=new Map(),siblings=new Map();
    const items=[...article.querySelectorAll('p,li,table,blockquote,[data-ov-block]')].map(node=>{
      const quote=node.localName==='table'?[...node.rows].map(r=>[...r.cells].map(c=>c.textContent).join(' | ')).join('\n'):node.dataset.ovQuote||node.textContent.trim();
      const occurrence=seen.get(quote)??0;
      seen.set(quote,occurrence+1);
      const blockTag=node.localName,key=JSON.stringify([blockTag,quote]);
      const tagIndex=byType.get(key)??0;
      byType.set(key,tagIndex+1);
      if(!siblings.has(blockTag))siblings.set(blockTag,[]);
      const item={node,quote,occurrence,blockTag,tagIndex};
      siblings.get(blockTag).push(item);
      return item;
    });
    for(const group of siblings.values())group.forEach((item,i)=>{
      item.tagCount=byType.get(JSON.stringify([item.blockTag,item.quote]));
      // Interleaved headings and list items can move independently. For
      // repeats, keep evidence about neighbours of the same kind as well.
      if(item.tagCount>1)item.neighbours=[group[i-1],group[i+1]].map(b=>b?overviewFingerprint(b.quote):null);
    });
    return items;
  }
  function typedAnchor({blockTag,tagIndex,tagCount,neighbours}){
    if(blockTag===undefined)return {};
    valid(typeof blockTag==='string'&&Number.isSafeInteger(tagIndex)&&tagIndex>=0);
    const anchor={blockTag,tagIndex};
    if(tagCount!==undefined){
      valid(Number.isSafeInteger(tagCount)&&tagCount>tagIndex);
      anchor.tagCount=tagCount;
      if(neighbours!==undefined){
        valid(Array.isArray(neighbours)&&neighbours.length===2&&neighbours.every(s=>s===null||typeof s==='string'));
        anchor.neighbours=neighbours;
      }
    }
    return anchor;
  }
  function valid(ok){if(!ok)throw new Error('Invalid notes')}
  function legacyEntry(key,kind,note){
    valid(typeof key==='string'&&key.trim()&&typeof note==='string');
    valid(kind==='comment'?note.trim():typeof kind==='string'&&Object.hasOwn(kinds(),kind));
    return {key,kind,note};
  }
  function preferences({theme,scheme,marking,rememberTheme,printMarks}){
    valid(themes.includes(theme)&&schemes.includes(scheme));
    for(const option of [marking,rememberTheme,printMarks])valid(option===undefined||typeof option==='boolean');
    return {theme,scheme,marking:marking??state.marking,rememberTheme:rememberTheme??state.rememberTheme,
      printMarks:printMarks??state.printMarks};
  }
  function verifySource(data){
    valid(typeof data.archiveIds==='string');
    const ids=data.archiveIds?data.archiveIds.split('.'):[];
    valid(new Set(ids).size===ids.length&&(ids.length?ids.every(id=>Object.hasOwn(archiveIdentity,id)):!keys.length));
    if(data.archiveIdentity===undefined)return false;
    const map=data.archiveIdentity;
    valid(map&&typeof map==='object'&&!Array.isArray(map)&&Object.keys(map).length===ids.length);
    valid(ids.every(id=>Object.hasOwn(map,id)&&typeof map[id]==='string'&&
      (!map[id]||!archiveIdentity[id]||map[id]===archiveIdentity[id])));
    return !!ids.length&&ids.every(id=>map[id]&&archiveIdentity[id]);
  }
  function parseBackup(data){
    valid(data.format===format);
    verifySource(data);
    valid(Array.isArray(data.notes));
    const ids=new Set();
    const notes=data.notes.map(record=>{
      const {origin,panel,panelId,kind,note,quote,occurrence,blockTag,legacyKey,reattached,id,versionOf,priorAnchors}=record;
      valid(origin==='current'||origin==='original'&&imported);
      valid(typeof note==='string'&&typeof quote==='string'&&Number.isSafeInteger(occurrence)&&occurrence>=0);
      valid(kind==='comment'?note.trim()&&!quote:typeof kind==='string'&&Object.hasOwn(kinds(),kind)&&quote);
      const entry={origin,...restorePanel(origin,panel,panelId),kind,note,quote,occurrence,...typedAnchor(record)};
      if(legacyKey!==undefined)entry.legacyKey=legacyEntry(legacyKey,kind,note).key;
      if(reattached!==undefined){
        valid(legacyKey&&reattached===true);
        entry.reattached=true;
      }
      // Older exports have no id. Keep them readable without inventing a
      // new identity each time the same backup is imported.
      if(id!==undefined){
        valid(typeof id==='string'&&/^[a-f0-9]{32}$/.test(id)&&!ids.has(id));
        ids.add(id);entry.id=id;
      }
      if(priorAnchors!==undefined){
        valid(Array.isArray(priorAnchors));
        entry.priorAnchors=priorAnchors.map(anchor=>{
          const {panel,panelId,quote,occurrence}=anchor;
          valid(typeof quote==='string'&&(kind==='comment'?!quote:quote)&&Number.isSafeInteger(occurrence)&&occurrence>=0);
          return {...restorePanel(origin,panel,panelId),quote,occurrence,...typedAnchor(anchor)};
        });
      }
      if(versionOf!==undefined){
        valid(id&&typeof versionOf==='string'&&/^[a-f0-9]{32}$/.test(versionOf)&&versionOf!==id);
        entry.versionOf=versionOf;
      }
      if(origin==='original'&&legacyKey&&panelId&&!blockTag&&!reattached&&!priorAnchors&&kind!=='comment'){
        const original=originalBlocks().get(legacyKey);
        if(original?.panelId===panelId&&original.quote===quote)Object.assign(entry,typedAnchor(original));
      }
      return entry;
    });
    // Older native exports only recorded ordinals. A second occurrence in
    // the same backup proves that a now-unique quote cannot be trusted.
    const groups=new Map();
    for(const n of notes){
      if(!n.blockTag||n.tagCount!==undefined)continue;
      const key=JSON.stringify([n.origin,n.panelId??n.panel,n.blockTag,n.quote]);
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(n);
    }
    for(const group of groups.values()){
      const count=group.reduce((max,n)=>Math.max(max,n.tagIndex+1),0);
      if(count>1)for(const n of group)n.tagCount=count;
    }
    // Retry the original keys in native backups too. An older importer may
    // have quarantined a valid key before this template was supported.
    const candidates=data.unmatched===undefined?[]:data.unmatched,unmatched=[];
    valid(Array.isArray(candidates)&&(!candidates.length||imported));
    // If the old file proves more occurrences existed than are still on
    // this page, quarantine the entire series. Preserve that evidence on
    // each unresolved record when another one is reattached by hand.
    const missing=new Map();
    for(const {key,kind,missingKey} of candidates){
      if(kind==='comment'||typeof key!=='string')continue;
      const base=key.split('\t')[0];
      if(missingKey!==undefined){
        valid(typeof missingKey==='string'&&missingKey.split('\t')[0]===base);
        if(!originalBlocks().get(missingKey))missing.set(base,missingKey);
      }
      if(!originalBlocks().get(key))missing.set(base,key);
    }
    for(const {key,kind,note} of candidates){
      const entry=legacyEntry(key,kind,note);
      const panel=panelIds.get(key);
      const absent=missing.get(key.split('\t')[0]);
      if(kind!=='comment'&&absent&&absent!==key)entry.missingKey=absent;
      const target=kind==='comment'?
        panel!=null&&{origin:'original',...panelRef('original',panel),quote:'',occurrence:0}:
        !absent&&originalBlocks().get(key);
      if(target)notes.push({...target,kind,note,legacyKey:key});
      else unmatched.push(entry);
    }
    return {format,archiveIds,archiveIdentity,...preferences(data),notes,unmatched};
  }
  let originalPositions;
  function originalBlocks(){
    if(originalPositions)return originalPositions;
    const positions=new Map(),origin='original';
    imported.panels.forEach((p,panel)=>{
      if(panelIds.get(p.id)!==panel)return;
      const items=blocks(articleFor(p)),keys=p.legacyKeys??[];
      if(p.legacyBlocks){
        const seen=new Map();
        for(const item of items){
          const {node,quote,occurrence}=item;
          const i=node.dataset.ovBlock,block=p.legacyBlocks[i];
          if(!block||block.tag!==node.localName||!quote)continue;
          // JavaScript's slice can end on an unpaired high surrogate. The
          // Python key omits it to keep the embedded HTML valid UTF-8.
          const base=p.id+'|'+block.tag+'|'+block.raw.slice(0,80);
          if(keys[i]?.split('\t')[0]!==base.replace(/[\ud800-\udbff]$/,''))continue;
          const n=seen.get(base)??0,key=base+(n?'\t'+n:'');
          seen.set(base,n+1);
          positions.set(key,positions.has(key)?null:{origin,...panelRef(origin,panel),quote,occurrence,...typedAnchor(item)});
        }
        return;
      }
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
        positions.set(key,!item?.quote||positions.has(key)?null:{origin,...panelRef(origin,panel),quote:item.quote,occurrence:item.occurrence});
      });
    });
    originalPositions=positions;
    return positions;
  }
  function fromLegacy(data){
    valid(imported&&data.comments&&typeof data.comments==='object'&&!Array.isArray(data.comments)&&Array.isArray(data.marks));
    const unmatched=[],seen=new Set();
    for(const [key,note] of Object.entries(data.comments)){
      valid(key.trim()&&typeof note==='string');
      if(note.trim())unmatched.push(legacyEntry(key,'comment',note));
    }
    for(const {key,kind,note} of data.marks){
      valid(kind!=='comment');
      const entry=legacyEntry(key,kind,note);
      // The old board keyed a single mark per block. Keep differing notes.
      const value=JSON.stringify(entry);
      if(seen.has(value))continue;
      seen.add(value);
      unmatched.push(entry);
    }
    return parseBackup({...state,notes:[],unmatched});
  }
  function restore(){
    state={format,archiveIds,archiveIdentity,theme:initialTheme,scheme:initialScheme,marking:!imported,
      rememberTheme:!template,printMarks:template,notes:[],unmatched:[]};
    state=latest();
    try{
      previous=localStorage.getItem(oldKey);
      const prefs=localStorage.getItem(prefsKey);
      if(prefs!==null){
        const saved=JSON.parse(prefs);
        // Keep the preferences of users upgrading a board in place.
        Object.assign(state,preferences({rememberTheme:true,...saved}));
        if(!state.rememberTheme)Object.assign(state,{theme:initialTheme,scheme:initialScheme});
      }
    }catch{warning='read'}
  }
  function savePreferences(){
    try{localStorage.setItem(prefsKey,JSON.stringify(preferences(state)))}
    catch{warning='write'}
  }
  // Once a read or write fails, keep the working copy exportable. A later
  // change must never overwrite the saved records with a partial snapshot.
  function latest(){
    if(warning)return state;
    try{
      const raw=localStorage.getItem(storageKey);
      if(raw===null)return {...state,notes:[],unmatched:[]};
      const data=JSON.parse(raw);
      valid(data.archiveIds===archiveIds&&data.archiveIdentity!==undefined);
      return parseBackup({...data,...preferences(state)});
    }catch{warning='read';return state}
  }
  function waitForSave(event){
    event.preventDefault();event.returnValue=true;
  }
  async function changeNotes(change,committed){
    // Serialize the read/compare/write together, including autosave and discard.
    // Browsers without Web Locks still re-read before every synchronous change.
    const commit=()=>{
      const current=latest(),next=change(current);
      state=next||current;
      if(next&&!warning){
        const {notes,unmatched}=next;
        try{localStorage.setItem(storageKey,JSON.stringify({format,archiveIds,archiveIdentity,notes,unmatched}))}
        catch{warning='write'}
      }
      committed?.(!!next);
      return !!next;
    };
    const root=page.querySelector('.ov');
    if(root){
      root.inert=true;
      root.setAttribute('aria-busy','true');
      notice(T('Saving…','正在保存…'));
    }
    window.addEventListener('beforeunload',waitForSave);
    try{
      if(!navigator.locks)return commit();
      return await navigator.locks.request(storageKey,commit);
    }catch(error){
      if(error.name!=='SecurityError')throw error;
      warning='lock';
      return commit();
    }finally{
      if(root){
        root.inert=false;
        root.removeAttribute('aria-busy');
        notice('');
      }
      window.removeEventListener('beforeunload',waitForSave);
    }
  }
  const content=({origin,panel,panelId,kind,note,quote,occurrence,blockTag,tagIndex,legacyKey,key})=>
    JSON.stringify([origin,panelId??panel,kind,note,quote,blockTag?[blockTag,tagIndex]:occurrence,legacyKey,key]);
  const same=(a,b)=>a.id===b.id&&a.versionOf===b.versionOf&&content(a)===content(b);
  function revise(current,before,after){
    const notes=current.notes.slice();
    if(before){
      const i=notes.findIndex(n=>same(n,before));
      if(i<0)return null;
      if(after)notes[i]=after;
      else notes.splice(i,1);
    }else if(after){
      if(after.id&&notes.some(n=>n.id===after.id))return null;
      notes.push(after);
    }
    return {...current,notes};
  }
  function replaceNote(before,after){
    return changeNotes(current=>revise(current,before,after));
  }
  // A reload can destroy the document before an asynchronous Web Lock is
  // granted. Journal the latest input synchronously, separately for each tab
  // and archive. Its precondition is the last *durable* version, not a queued one.
  function clearDraft(key){
    try{sessionStorage.removeItem(key)}catch{}
  }
  function stageDraft(key,before,after,discard){
    if(!before&&!after||before&&after&&same(before,after)){clearDraft(key);return true}
    try{
      sessionStorage.setItem(key,JSON.stringify({before:before||null,after:after||null,discard}));
      return true;
    }catch{return false}
  }
  function recoverComment(){
    // Each editor owns one journal. The unsuffixed v1 key is still readable.
    let keys;
    try{keys=Object.keys(sessionStorage).filter(k=>k===draftKey||k.startsWith(draftKey+':'))}catch{return}
    const pending=[],resolved=[];
    const check=n=>{
      if(n===null)return null;
      valid(n.kind==='comment');
      return parseBackup({...state,notes:[n],unmatched:[]}).notes[0];
    };
    for(const key of keys){
      try{
        const draft=JSON.parse(sessionStorage.getItem(key));
        const before=check(draft.before),after=check(draft.after);
        valid(before||after?.id);
        if(before&&after)valid(before.id===after.id);
        if(draft.conflict&&after)detachedDrafts.set(key,after);
        else pending.push({key,before,after,discard:draft.discard});
      }catch{ /* A damaged record must not prevent other drafts from loading. */ }
    }
    if(!pending.length)return;
    recovering=true;
    changeNotes(current=>{
      let next=current;
      for(const draft of pending){
        const {key,before,after,discard}=draft;
        const saved=revise(next,before,after);
        if(saved)next=saved;
        else if(!discard&&after&&!next.notes.some(n=>same(n,after))){
          // A later edit might restore the original text. Once a conflict is
          // known, only the user may resolve it, even on a subsequent reload.
          detachedDrafts.set(key,after);
          try{sessionStorage.setItem(key,JSON.stringify({...draft,conflict:true}))}catch{}
          continue;
        }
        resolved.push(key);
      }
      return next===current?null:next;
    },()=>{
      if(!warning)resolved.forEach(clearDraft);
    }).then(()=>{
      recovering=false;
      if(mode==='overview')draw(false);
    });
  }
  window.addEventListener('beforeunload',event=>{if(detachedDrafts.size)waitForSave(event)});
  function draftWarning(){
    return T('Unresolved drafts stay in this tab and are not included in the export. Save a copy before closing.',
      '未处理的草稿只留在当前标签页，不随批注导出。关闭前请另存一份。');
  }
  function unresolvedComment(key,entry){
    const done=()=>{detachedDrafts.delete(key);clearDraft(key);draw(false)};
    return el('section','ovUnmatched',el('strong','',conflictHint()),
      el('p','',T('Unsaved comment','未保存的评论')+' · '+panelLabel(entry)),
      el('p','',entry.note),el('div','ovTools',
        btn('ovPrimary',T('Save a copy','另存一份'),async()=>{
          if(await replaceNote(null,{...entry,id:noteId()})&&!warning)done();
          else notice(storageHint());
        }),
        btn('readLink',T('Discard draft','放弃草稿'),done)));
  }
  function conflictHint(){
    return T('Another tab changed or deleted this entry. Its changes were kept.',
      '另一标签页已修改或删除这条批注，已保留该标签页的操作。');
  }
  function notice(message){
    const status=page.querySelector('.ovStatus');
    if(status)status.textContent=message;
  }
  window.addEventListener('storage',event=>{
    if(event.key===storageKey)notice(T('Another tab changed notes. Reopen this view to refresh.',
      '其他标签页已更新批注，重新进入此页可查看。'));
  });
  function storageHint(){
    if(warning)return T('Browser storage unavailable. Changes in this tab may be unsaved. Export notes JSON before closing.',
      '浏览器存储异常，本页的修改可能未保存。关闭前请导出批注 JSON。');
    if(!verifySource(state))return T('Source identity unavailable. Verify the source before using these notes.',
      '缺少档案来源标识，请核对来源后再使用批注。');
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
  function matchesBlock(note,block){
    if(note.quote!==block.quote)return false;
    if(note.blockTag){
      if(note.blockTag!==block.blockTag||note.tagIndex!==block.tagIndex)return false;
      if(note.tagCount!==undefined&&note.tagCount!==block.tagCount)return false;
      return !note.neighbours||note.neighbours.every((s,i)=>s===null||s===block.neighbours?.[i]);
    }
    if(note.origin==='original'&&note.legacyKey&&!note.reattached&&!note.priorAnchors){
      const old=originalBlocks().get(note.legacyKey);
      if(old?.blockTag)return old.blockTag===block.blockTag&&old.tagIndex===block.tagIndex;
    }
    return note.occurrence===block.occurrence;
  }
  function feedback(notes){
    const groups=[],detached=notes.filter(n=>!located(n));
    for(const origin of imported?['original','current']:['current']){
      panels(origin).forEach((p,panel)=>{
        const items=notes.filter(n=>located(n)&&n.origin===origin&&n.panel===panel);
        if(!items.length)return;
        const targets=blocks(articleFor(p)),entries=[];
        for(const n of items){
          const rank=targets.findIndex(t=>matchesBlock(n,t));
          if(n.kind!=='comment'&&rank<0)detached.push(n);
          else entries.push({n,rank,block:targets[rank]});
        }
        if(entries.length)groups.push({origin,panel,p,entries});
      });
    }
    return {groups,detached};
  }
  const answers=classic=>typeof overviewAnswerLines==='function'?overviewAnswerLines(classic):[];
  function compose(){
    const escape=s=>s.replace(/[\\`*_[\]<>#|!&]/g,'\\$&').replace(/\r?\n/g,'\n> ');
    const out=['# '+T('Review feedback','复练反馈')];
    const {groups,detached}=feedback(state.notes);
    for(const {origin,p,entries} of groups){
      out.push('## '+sourceLabel(origin)+' · '+escape((p.id?p.id+' · ':'')+p.title));
      for(const {n:{kind,quote,note}} of entries){
        if(quote)out.push('> '+escape(quote));
        out.push('**'+tag(kind)+'** '+escape(note));
      }
    }
    const decisions=answers();
    if(decisions.length)out.push(decisions.join('\n'));
    if(detached.length){
      out.push('## '+detachedTitle());
      for(const n of detached){
        out.push('### '+sourceLabel(n.origin)+' · '+escape(panelLabel(n)));
        if(n.quote)out.push('> '+escape(n.quote));
        out.push('**'+tag(n.kind)+'** '+escape(n.note));
      }
    }
    if(state.unmatched.length){
      out.push('## '+unmatchedTitle());
      for(const {key,kind,note} of state.unmatched)out.push('> '+escape(key)+'\n\n**'+tag(kind)+'** '+escape(note));
    }
    return out.join('\n\n');
  }
  function classicReply(){
    const out=['# Re: '+(imported?.title||sections().overview)],comments=[],marks=[];
    const quote=note=>note.trim()?note.trim().split(/\r?\n/).map(line=>'  > '+line):[];
    for(const {origin,p,panel,entries} of feedback(state.notes).groups){
      const key=p.id||sourceLabel(origin)+' '+String.fromCharCode(65+panel);
      for(const {n,block} of entries.sort((a,b)=>a.rank-b.rank)){
        if(n.kind==='comment')comments.push('- **'+key+' · '+p.title+'**',...quote(n.note));
        else{
          const raw=p.legacyBlocks?.[block.node.dataset.ovBlock]?.raw;
          const text=(raw??(block.node.localName==='table'?n.quote.replaceAll(' | ',' '):n.quote)).replace(/\s+/g,' ');
          marks.push('- **'+key+' · '+tag(n.kind)+'** "'+(text.length>60?text.slice(0,60).trimEnd()+'…':text)+'"',...quote(n.note));
        }
      }
    }
    const decisions=answers(true);
    if(decisions.length)out.push('',...decisions);
    if(comments.length)out.push('','## '+T('Comments','评论'),...comments);
    if(marks.length)out.push('','## '+T('Annotations','标注'),...marks);
    if(comments.length||marks.some(line=>line.startsWith('  > ')))out.push('',T('_Lines starting with ">" are reader input._','_以 ">" 开头的行是读者输入的文字。_'));
    return out.join('\n')+'\n';
  }
  function portableSource(raw){
    // The three HTML entry points have redirects at the new root. Other
    // relative files live in the preserved tree. Leave external URLs alone.
    return raw.replace(/(\]\()((?:[^()\s]|\([^()\s]*\))+)\)/g,(whole,start,url)=>{
      const path=url.replace(/^\.\//,'');
      if(/^(?:[a-z][\w+.-]*:|[\/\\#?]|\.\.\/|legacy-original\/|(?:我的面试档案|面试检索与回听|面试复练概览)\.html(?:[#?]|$))/i.test(path))return whole;
      return start+'legacy-original/'+path+')';
    });
  }
  function showCopy(title,content,variants){
    const field=named(el('textarea'),title);
    field.value=content;field.readOnly=true;field.rows=14;
    const hint=el('small');hint.setAttribute('role','status');
    const copy=btn('action',T('Copy','复制'),async()=>{
      try{await navigator.clipboard.writeText(content);hint.textContent=T('Copied','已复制')}
      catch{field.focus();field.select();hint.textContent=T('Copy the selected text manually.','请手动复制选中的文字。')}
    });
    const body=el('div','modalBody field'),original=content;
    if(variants)body.append(dropdown(T('Markdown version','Markdown 版本'),
      [['original',variants[0]],['alternate',variants[1]]],'original',value=>{
        content=value==='original'?original:variants[2]();
        field.value=content;hint.textContent='';
      }));
    body.append(field);
    reader.replaceChildren(heading('reader',title,'',()=>reader.close()),body,
      el('div','modalFoot',hint,btn('outline',T('Download Markdown','下载 Markdown'),()=>saveText('review.md',content,'text/markdown'),'download'),copy));
    reader.showModal();field.focus();field.select();
  }
  // Rebuild counts, the print copy and the affected notes together, keeping
  // the initiating control at the same viewport position even in a long grid.
  function refresh(anchor){
    const key=anchor.dataset.ovFocus,top=anchor.getBoundingClientRect().top;
    const scroll=paper.scrollTop;
    draw(false);
    paper.scrollTop=scroll;
    const target=page.querySelector('[data-ov-focus="'+key+'"]');
    if(target){
      paper.scrollTop+=target.getBoundingClientRect().top-top;
      target.focus({preventScroll:true});
    }
  }
  const noteId=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('');
  function annotate(base,existing,panel,anchor){
    const entry=existing||{id:noteId(),origin:source,...panelRef(source,panel),kind:base?'':'comment',note:'',quote:base?.quote??'',occurrence:base?.occurrence??0,...typedAnchor(base??{})};
    const isComment=entry.kind==='comment',note=named(el('textarea'),isComment?comment():T('Note','备注'));
    const journal=isComment?draftKey+':'+noteId():null;
    note.value=entry.note;note.rows=5;
    const body=el('div','modalBody field');
    let kind=entry.kind,last=existing,durable=existing,queue,desired,staged;
    const clearRemoves=isComment&&entry.origin==='original'&&!!existing;
    const refillId=clearRemoves&&!entry.id?noteId():null;
    const preview=()=>{
      if(clearRemoves&&!note.value.trim())return null;
      const value={...entry,kind,note:note.value};
      // A cleared anonymous legacy comment becomes a new entry on refill.
      if(refillId&&!durable)value.id=refillId;
      else if(refillId&&durable.id===refillId)value.id=durable.id;
      return value;
    };
    function write(value,discard=false){
      if(!isComment)return replaceNote(existing,value);
      desired=value;
      staged=stageDraft(journal,durable,desired,discard);
      // Consecutive keystrokes waiting on the same lock share one commit.
      // Advance the baseline inside that lock, before the next input event.
      if(!queue)queue=Promise.resolve().then(()=>changeNotes(current=>revise(current,last,desired),saved=>{
        queue=null;
        if(saved){
          last=desired;
          if(!warning){durable=desired;clearDraft(journal)}
        }else if(discard)clearDraft(journal);
      }));
      return queue;
    }
    const hint=el('small');hint.setAttribute('role','status');
    function update(){
      apply.disabled=!kind||isComment&&!note.value.trim()&&!clearRemoves;
      if(isComment){
        hint.textContent=T('Saving…','正在保存…');
        const pending=write(apply.disabled?existing:preview(),apply.disabled);
        if(!staged)hint.textContent=T('Wait for saving to finish before reloading.','请等保存完成后再刷新。');
        pending.then(saved=>{
          if(queue)return;
          hint.textContent=!saved?conflictHint():warning?storageHint():
            clearRemoves&&!desired?T('Comment removed. Cancel to restore it.','评论已移除。取消编辑可恢复。'):
            apply.disabled&&existing?T('Use Delete to remove this comment.','如需移除这条评论，请使用删除按钮。'):
            T('Saved automatically in this browser.','已在本浏览器自动保存。');
          if(warning||!saved)watchChanges();
        });
        return;
      }
      watchChanges();
    }
    if(entry.quote){
      const options=dropdown(T('Annotation type','标注类型'),[['',T('Choose a type','选择标注类型')],...Object.entries(kinds())],kind,v=>{kind=v;update()});
      body.append(el('div','modalHint',entry.quote),options);
    }
    note.placeholder=isComment?T('What stood out in this panel?','对这个面板有什么看法？'):T('Optional note','添加备注（选填）');
    const finish=()=>{closeEditor();refresh(anchor)};
    const apply=btn('action',T('Save','保存'),async()=>{
      const value=preview();
      apply.disabled=true;
      if(await write(value)){finish();return}
      if(!value){finish();notice(conflictHint());return}
      apply.disabled=false;
      ask(T('Save a separate copy?','另存一份批注？'),conflictHint()+' '+T('Keep your text as a new entry?','要把你的内容另存为新批注吗？'),
        T('Save a copy','另存一份'),async()=>{
          const saved=await replaceNote(null,{...value,id:noteId()});
          if(isComment&&saved&&!warning)clearDraft(journal);
          finish();
        });
    });
    const title=isComment?comment():T('Annotate paragraph','段落标注');
    body.append(note);
    if(isComment){
      if(clearRemoves)body.append(el('small','',T('Clearing this comment removes it automatically.','清空此评论会自动移除它。')));
      body.append(hint);
      // Only roll back our own last autosave. A peer's edits or deletion win.
      rollbackEdit=async()=>{
        const saved=await write(existing,true);
        refresh(anchor);
        if(!saved)notice(conflictHint());
      };
    }
    editor.replaceChildren(heading('editor',title,panels(entry.origin)[entry.panel].title,dismissEditor),body,
      el('div','modalFoot',btn('outline',T('Cancel','取消'),dismissEditor),apply));
    changedForm=()=>kind!==entry.kind||note.value!==entry.note;
    apply.disabled=!kind||isComment&&!note.value.trim();
    note.oninput=update;editor.showModal();
    (kind?note:body.querySelector('select')).focus();
  }

  // Match each old id-less entry at most once against the pre-import state.
  // Two independently created IDs remain distinct even on identical text.
  function additions(existing,incoming){
    const ids=new Set(existing.map(n=>n.id).filter(Boolean));
    const known=new Set(incoming.map(n=>n.id).filter(Boolean));
    const counts=new Map();
    for(const n of existing){
      if(known.has(n.id))continue;
      const key=content(n);
      if(!counts.has(key))counts.set(key,{anonymous:0,identified:0});
      counts.get(key)[n.id?'identified':'anonymous']++;
    }
    return incoming.filter(n=>{
      if(ids.has(n.id))return false;
      const copies=counts.get(content(n));
      if(!n.id&&copies?.identified){copies.identified--;return false}
      if(copies?.anonymous){copies.anonymous--;return false}
      return true;
    });
  }
  function legacyPreview(incoming,old){
    const first=incoming.notes[0]??incoming.unmatched[0];
    const panel=first?.origin&&located(first)&&panels(first.origin)[first.panel];
    const destination=panel?(panel.id||sourceLabel(first.origin))+' · '+panel.title:unmatchedTitle();
    const sample=(first?.note||first?.quote||first?.key||'').slice(0,96);
    return (old?T('This legacy file has no archive ID. ','旧版文件没有档案 ID。'):'')+
      T('The source cannot be verified. Check that these notes belong to this archive before importing. ',
        '无法自动核对来源，请确认批注属于当前知识库后再导入。')+
      (first?T('Preview','预览')+' · '+destination+' · “'+sample+'” ':'');
  }
  // A split version gets its own ID but still belongs to the original note.
  // Compare both directions, even if the original was subsequently deleted.
  const family=n=>n.versionOf||n.id;
  const sameVersion=(a,b)=>!!a.id&&family(a)===family(b)&&content(a)===content(b);
  const usedToMatch=(a,b)=>a.priorAnchors?.some(anchor=>content({...a,...anchor,panelId:anchor.panelId,blockTag:anchor.blockTag,tagIndex:anchor.tagIndex})===content(b))||
    a.reattached&&!b.reattached&&a.legacyKey===b.legacyKey&&a.origin===b.origin&&a.kind===b.kind&&a.note===b.note;
  function reconcile(existing,incoming){
    const notes=existing.slice(),extra=[],alternates=[];
    const ids=new Set(existing.map(n=>n.id).filter(Boolean));
    const reserved=new Set(incoming.map(n=>n.id).filter(Boolean));
    const consumed=new Set();
    // Exact identities take precedence over anonymous matches. Adopt an ID
    // once so later files cannot repeatedly claim the same anonymous record.
    for(const n of incoming){
      if(n.id&&ids.has(n.id)){
        const i=existing.findIndex(e=>e.id===n.id);
        if(usedToMatch(n,existing[i])&&!usedToMatch(existing[i],n))notes[i]=n;
        continue;
      }
      const alternate=n.id&&existing.find(e=>sameVersion(e,n));
      if(alternate){
        alternates.push([alternate,n]);
        consumed.add(alternate);
        continue;
      }
      const i=existing.findIndex(e=>!reserved.has(e.id)&&!consumed.has(e)&&(!e.id||!n.id)&&
        (content(e)===content(n)||usedToMatch(e,n)||usedToMatch(n,e)));
      if(i<0){extra.push(n);continue}
      const prior=existing[i];
      consumed.add(prior);
      if(usedToMatch(n,prior))notes[i]={...prior,...n};
      else if(n.id)notes[i]={...n,...prior};
    }
    return {notes,extra,alternates};
  }
  function compareVersions(existing,incoming){
    const conflicts=new Map(),local=new Map(existing.filter(n=>n.id).map(n=>[n.id,n]));
    for(const entry of incoming){
      const current=local.get(entry.id);
      if(!current||content(current)===content(entry)||usedToMatch(current,entry)||usedToMatch(entry,current))continue;
      // A previous "keep both" assigned a fresh ID to this exact version.
      if(existing.some(n=>sameVersion(n,entry)))continue;
      conflicts.set(entry.id,entry);
    }
    const describe=n=>[sourceLabel(n.origin),panelLabel(n),tag(n.kind),
      n.legacyKey,n.quote&&'#'+(n.occurrence+1)+' '+n.quote,n.note].filter(Boolean).join(' · ');
    const lines=[];
    for(const [id,n] of conflicts){
      lines.push(T('Local','本地')+' · '+describe(local.get(id)),T('Incoming','导入')+' · '+describe(n));
    }
    const summary=lines.length?'\n'+T('Conflicting versions','同一批注的版本冲突')+' · '+conflicts.size+'\n'+lines.join('\n'):'';
    return {conflicts,summary};
  }
  async function importFile(file,status){
    if(!file)return;
    try{
      const data=JSON.parse((typeof file==='string'?file:await file.text()).replace(/^\uFEFF/,''));
      const old=data.format===oldFormat;
      if(data.asks!==undefined)valid(validateOverviewAnswers(data.asks));
      const incoming=old?fromLegacy(data):parseBackup(data);
      const baseline=latest();
      const {conflicts,summary}=compareVersions(baseline.notes,incoming.notes);
      const {notes:merged,extra,alternates}=reconcile(baseline.notes,incoming.notes);
      const attached=notes=>notes.filter(n=>n.legacyKey).map(n=>legacyEntry(n.legacyKey,n.kind,n.note));
      // An attachment can arrive before or after the old backup. Retire only
      // the matching key, kind and text, preserving alternate comments.
      const retained=additions(attached(extra),baseline.unmatched);
      const localOnly=additions(incoming.notes.filter(n=>n.legacyKey),baseline.notes.filter(n=>n.legacyKey));
      const unmatched=additions([...attached(localOnly),...retained],incoming.unmatched);
      if(!status.isConnected)return;
      const {detached}=feedback([...extra,...conflicts.values()]);
      const changed=detached.filter(located).length;
      const unknown=detached.length-changed;
      const count=extra.length+unmatched.length;
      const message=conflicts.size?
        T('Choose how to handle conflicting versions below. Import will also load display settings and '+count+' other new entries.',
          '请核对下列冲突并选择处理方式。导入时还会载入显示设置和另外 '+count+' 条新批注。'):
        T('Add '+count+' new entries and load display settings.','新增 '+count+' 条批注，并载入显示设置。');
      const missing=unmatched.length?T(' '+unmatched.length+' unmatched entries will be kept separately for review.',
        '其中 '+unmatched.length+' 条无法匹配，将单独保留，供核对后重新关联。'):'';
      const warning=changed?T(' '+changed+' marks no longer match the text. Their quotes will remain in Notes.',
        '其中 '+changed+' 条标注未匹配到原段落，原引文将保留在批注中。'):'';
      const check=old||!verifySource(data)?legacyPreview(incoming,old):'';
      const review=unknown?T(' '+unknown+' entries have only an old position or lack a unique matching panel ID. Check and attach them manually.',
        ' '+unknown+' 条批注仅有旧序号，或面板 ID 无法唯一匹配。请核对后手动关联。'):'';
      const detachedAnswers=data.asks===undefined?0:unmatchedOverviewAnswers(data.asks);
      const answerSnapshot=()=>data.asks===undefined?null:JSON.stringify(exportOverviewAnswers());
      const previewAnswers=answerSnapshot();
      const includesAnswers=data.asks===undefined?'':T(' Includes answers. Existing answers to the same questions will be updated.',
        ' 包含答题记录，已有同题答案将更新。')+(detachedAnswers?
          T(' Unmatched answers kept in backup only: ',' 未匹配的答案仅保留在备份中，共 ')+detachedAnswers:'');
      let choice='both';
      ask(T('Import notes?','导入批注？'),check+message+warning+review+missing+includesAnswers+summary,
        T('Import','导入'),async()=>{
          const saved=await changeNotes(current=>{
            // The decision applies only to the versions the user inspected.
            if(previewAnswers!==answerSnapshot()||
              JSON.stringify([baseline.notes,baseline.unmatched])!==JSON.stringify([current.notes,current.unmatched]))return null;
            const notes=merged.map(n=>choice==='incoming'&&conflicts.has(n.id)?conflicts.get(n.id):n);
            if(choice==='both')for(const n of conflicts.values())notes.push({...n,id:noteId(),versionOf:family(n)});
            if(choice==='incoming')for(const [prior,n] of alternates){
              // Replacing a primary can remove the very version that matched
              // the incoming alternate. Keep its copy from the same file.
              if(conflicts.has(prior.id)&&!notes.some(e=>sameVersion(e,n)))notes.push(n);
            }
            return {...incoming,notes:[...notes,...extra],unmatched:[...retained,...unmatched]};
          },accepted=>{
            if(accepted&&data.asks!==undefined)importOverviewAnswers(data.asks);
          });
          if(!saved){
            draw(false);
            notice(T('Notes or answers changed in another tab. Nothing was imported. Preview the file again.',
              '其他标签页已更新批注或答案，本次未导入。请重新预览文件。'));
            return;
          }
          if(old){source='original';index=extra.find(located)?.panel??0}
          savePreferences();draw();
        });
      if(conflicts.size){
        const select=dropdown(T('Resolve conflicts','处理所有版本冲突'),[
          ['both',T('Keep both versions','两版都保留')],['local',T('Keep local versions','保留本地版本')],
          ['incoming',T('Replace with incoming versions','采用导入版本，替换本地版本')]],choice,v=>choice=v);
        confirmBox.querySelector('.modalFoot').prepend(select);
      }
    }catch{
      status.textContent=T('Invalid notes or incompatible archive. Nothing was imported.',
        '批注格式有误或知识库不匹配。未导入任何内容。');
    }
  }
  function attach(entry,legacy){
    const {kind,note,key}=entry,origin=legacy?'original':entry.origin;
    const choices=[],labels=[['',T('Choose a destination','选择关联位置')]];
    panels(origin).forEach((p,panel)=>{
      if(origin==='original'&&panelIds.get(p.id)!==panel)return;
      const targets=kind==='comment'?[{quote:'',occurrence:0}]:blocks(articleFor(p)).filter(b=>b.quote);
      targets.forEach((target,i)=>{
        const {quote,occurrence}=target;
        labels.push([String(choices.length),(p.id?p.id+' · ':'')+p.title+(quote?' · '+(i+1)+' · '+quote:'')]);
        const base=legacy?{origin,kind,note,legacyKey:key,reattached:true}:entry;
        const next={...base,...panelRef(origin,panel),quote,occurrence,...typedAnchor(target)};
        if(!target.neighbours)delete next.neighbours;
        if(!legacy){
          const anchor={panel:entry.panel,quote:entry.quote,occurrence:entry.occurrence,...typedAnchor(entry)};
          if(entry.panelId!==undefined)anchor.panelId=entry.panelId;
          next.priorAnchors=[...entry.priorAnchors??[],anchor];
        }
        choices.push(next);
      });
    });
    let choice;
    const select=dropdown(T('Destination','关联位置'),labels,'',v=>{choice=choices[v];apply.disabled=!choice});
    const apply=btn('action',T('Attach','关联'),async()=>{
      apply.disabled=true;
      const saved=legacy?await changeNotes(current=>{
        const unmatched=current.unmatched.slice(),i=unmatched.findIndex(n=>same(n,entry));
        if(i<0)return null;
        unmatched.splice(i,1);
        return {...current,unmatched,notes:[...current.notes,choice]};
      }):await replaceNote(entry,choice);
      if(saved){source=origin;index=choice.panel}
      closeEditor();draw();
      if(!saved)notice(conflictHint());
    });
    apply.disabled=true;
    editor.replaceChildren(heading('editor',tag(kind),key||entry.quote||panelLabel(entry),closeEditor),el('div','modalBody field',el('p','',note),select),
      el('div','modalFoot',btn('outline',T('Cancel','取消'),closeEditor),apply));
    editor.showModal();
  }
  function unmatchedNotes(){
    const area=el('section','ovUnmatched',el('h3','',unmatchedTitle()+' · '+state.unmatched.length),
      el('small','',T('These entries are included in exports. Select a destination to attach one.',
        '以下批注会随 JSON 和汇总一同导出。核对原标识后可手动关联。')));
    for(const entry of state.unmatched){
      const {key,kind,note}=entry;
      const card=el('div','ovNote',el('strong','',tag(kind)),el('p','ovQuote',key),el('p','',note));
      card.dataset.kind=kind;
      card.append(btn('readLink',T('Attach','关联'),()=>attach(entry,true)));
      area.append(card);
    }
    return area;
  }
  function unassignedNotes(notes){
    const area=el('section','ovUnmatched',el('h3','',detachedTitle()+' · '+notes.length),
      el('small','',T('An old position or ambiguous panel ID cannot identify a panel. Check each entry before attaching it.',
        '仅凭旧序号或重复、已移除的面板 ID 无法确定归属。请逐条核对后关联。')));
    for(const entry of notes){
      const card=el('div','ovNote',el('strong','',tag(entry.kind)+' · '+panelLabel(entry)));
      card.dataset.kind=entry.kind;
      if(entry.quote)card.append(el('p','ovQuote',entry.quote));
      if(entry.note)card.append(el('p','',entry.note));
      const remove=()=>ask(T('Delete this entry?','删除这条批注？'),entry.note||entry.quote,T('Delete','删除'),async()=>{
        const saved=await replaceNote(entry,null);
        draw(false);
        if(!saved)notice(conflictHint());
      });
      card.append(el('div','ovTools',btn('readLink',T('Attach','关联'),()=>attach(entry,false)),
        btn('readLink',T('Delete','删除'),remove)));
      area.append(card);
    }
    return area;
  }
  function noteCard(entry,target,fallback){
    const remove=()=>ask(T('Delete this entry?','删除这条批注？'),entry.note||entry.quote,T('Delete','删除'),async()=>{
      const saved=await replaceNote(entry,null);
      refresh(fallback);
      if(!saved)notice(conflictHint());
    });
    const card=el('div','ovNote',el('strong','',tag(entry.kind)));
    card.dataset.kind=entry.kind;
    if(target)card.append(btn('ovQuote',entry.quote,()=>{target.scrollIntoView({block:'center'});target.focus({preventScroll:true})}));
    else if(entry.quote)card.append(el('p','ovQuote',entry.quote),el('small','',T('Paragraph changed','原段落有变动')),
      btn('readLink',T('Attach','关联'),()=>attach(entry,false)));
    if(entry.note)card.append(el('p','',entry.note));
    card.append(el('div','ovTools',btn('readLink ovEdit',T('Edit','编辑'),e=>annotate(null,entry,entry.panel,e.currentTarget),'pencil'),btn('readLink',T('Delete','删除'),remove)));
    return card;
  }
  const markLabel=n=>tag(n.kind)+(n.note?' · '+n.note:'');
  return function overview(){
    if(!state){restore();recoverComment()}
    else state=latest();
    if(recovering){page.append(el('p','',T('Restoring comment…','正在恢复评论…')));return}
    const root=el('section','ov'),list=panels(source);
    const status=el('small','ovStatus');status.setAttribute('role','status');
    const hint=el('small','');
    function paint(){
      root.dataset.theme=state.theme;root.dataset.scheme=state.scheme;
      root.classList.toggle('ovReadOnly',!state.marking);
      for(const b of root.querySelectorAll('.ovInline button'))b.setAttribute('aria-disabled',!state.marking);
      hint.textContent=storageHint();hint.classList.toggle('ovWarning',!!warning||!verifySource(state));
    }
    paint();
    const tools=el('div','ovTools');
    if(imported)tools.append(dropdown(T('Source','概览版本'),['original','current'].map(k=>[k,sourceLabel(k)]),source,v=>{source=v;index=0;draw()}));
    tools.append(dropdown(T('Theme','主题'),[['paper',T('Paper','纸张')],['blueprint',T('Blueprint','蓝图')],['shadcn',T('Minimal','简约')]],
      state.theme,v=>{state.theme=v;savePreferences();paint()}),
      dropdown(T('Appearance','明暗模式'),[['auto',T('System','跟随系统')],['light',T('Light','浅色')],['dark',T('Dark','深色')]],
      state.scheme,v=>{state.scheme=v;savePreferences();paint()}));
    const tabs=el('nav','ovTabs');
    tabs.setAttribute('aria-label',T('Panels','概览面板'));
    const entries=i=>state.notes.filter(n=>located(n)&&n.origin===source&&n.panel===i);
    list.forEach((p,i)=>{
      const tab=btn('',p.title,()=>{index=i;showAll=false;draw();page.querySelector('.ovTabs [aria-pressed=true]').focus({preventScroll:true})});
      tab.setAttribute('aria-pressed',!showAll&&i===index);
      tab.prepend(el('small','',p.id||String(i+1).padStart(2,'0')));
      const count=entries(i).length;
      if(count)tab.append(el('span','',String(count)));
      tabs.append(tab);
    });
    const total=state.notes.length+state.unmatched.length;
    const reply=btn('ovPrimary',T('Review all notes','汇总批注')+' · '+total,
      ()=>showCopy(T('Reply Markdown','回复 Markdown'),compose(),[
        T('By source and panel','按来源与面板分组'),T('Classic · comments and annotations','旧版 · 评论与标注分组'),classicReply]),'topics');
    const changed=()=>{reply.disabled=!total&&!answers().length};
    changed();
    const copySource=()=>{
      const raw=source==='original'&&imported.source;
      showCopy(T('Source Markdown','源稿 Markdown'),raw||list.map(p=>'# '+p.title+'\n\n'+p.text).join('\n\n'),raw&&[
        T('Original · save in legacy-original/','原稿 · 保存到 legacy-original/'),
        T('Updated paths · save alongside index.html','补全路径 · 保存到 index.html 同级目录'),()=>portableSource(raw)]);
    };
    const file=el('input');file.type='file';file.accept='.json,application/json';file.hidden=true;
    file.onchange=()=>{importFile(file.files[0],status);file.value=''};
    const exportNotes=()=>{
      if(detachedDrafts.size)notice(draftWarning());
      const data=latest();
      const asks=typeof exportOverviewAnswers==='function'?exportOverviewAnswers():undefined;
      saveText('interview-atlas-notes.json',JSON.stringify({...data,asks},null,2),'application/json');
    };
    const extras=el('div','ovTools ovExtra',btn('readLink',T('Print all','打印全部'),()=>printBoard(state.printMarks)),
      btn('readLink',T('Print with annotations','带标注打印'),()=>printBoard(true)),
      btn('readLink',T('Copy source','复制源稿'),copySource,'transcript'),
      btn('readLink',backupName(),exportNotes,'download'),
      btn('readLink',T('Import notes JSON','导入批注 JSON'),()=>file.click()),file);
    if(imported){
      extras.append(dropdown(T('On reopen','重新打开时'),[
        ['original',T('Use original theme','使用原稿主题')],['remember',T('Remember theme','记住主题')]],
        state.rememberTheme?'remember':'original',value=>{state.rememberTheme=value==='remember';savePreferences();paint()}),
        dropdown(T('Default print','默认打印'),[['clean',T('Clean copy','净稿')],['marked',T('Include annotations','保留标注')]],
          state.printMarks?'marked':'clean',value=>{state.printMarks=value==='marked';savePreferences();paint();preparePrint()}));
    }
    const more=btn('readLink ovMore',T('More','更多操作'),()=>{expanded=!expanded;toggle()},'down');
    const toggle=()=>{more.setAttribute('aria-expanded',expanded);root.classList.toggle('ovExpanded',expanded)};
    toggle();
    const layout=btn('readLink',showAll?T('Single panel','单个面板'):T('All panels','全部面板'),()=>{showAll=!showAll;draw()});
    const marking=btn('readLink ovMode',T('Annotate','标注模式'),()=>{
      state.marking=!state.marking;
      marking.setAttribute('aria-pressed',state.marking);
      savePreferences();paint();
    },'pencil');
    marking.setAttribute('aria-pressed',state.marking);
    const actions=el('div','ovTools ovBar',layout,marking,reply,more,extras);
    root.append(el('div','ovHead',el('h1','',sections().overview),tools),
      el('small','',snapshotLabel(source==='original')),tabs,actions,hint,status);
    if(detachedDrafts.size)root.append(el('p','ovWarning',draftWarning()));
    for(const [key,draft] of detachedDrafts)root.append(unresolvedComment(key,draft));
    if(previous)root.append(el('div','ovTools',el('small','',T('An older copy is stored for this path. Check the source before importing.',
      '此路径有旧版批注，导入前请核对来源。')),btn('readLink',T('Review saved notes','核对旧版批注'),()=>importFile(previous,status))));
    if(state.unmatched.length)root.append(unmatchedNotes());
    const unassigned=state.notes.filter(n=>!located(n));
    if(unassigned.length)root.append(unassignedNotes(unassigned));
    const board=el('div',showAll?'ovAll':'');
    // Ctrl+P uses the selected default. Only matched marks enter the print
    // tree, never panel comments, controls or detached quotes.
    const print=el('section','ovPrint',el('h1','',sections().overview),el('small','',snapshotLabel(source==='original')));
    const printTargets=[];
    function preparePrint(marked=state.printMarks){
      print.querySelectorAll('.ovPrintMarks').forEach(n=>n.remove());
      if(!marked)return;
      for(const {node,matches} of printTargets){
        const inline=el('span','ovPrintMarks');
        for(const n of matches)inline.append(el('span','',markLabel(n)));
        if(node.localName==='table')node.parentElement.after(inline);
        else node.append(inline);
      }
    }
    function printBoard(marked){
      preparePrint(marked);
      try{window.print()}finally{preparePrint()}
    }
    list.forEach((p,i)=>{
      const article=articleFor(p),panelNotes=entries(i);
      if(panelNotes.length)for(const block of blocks(article)){
        const matches=panelNotes.filter(n=>n.kind!=='comment'&&matchesBlock(n,block));
        if(matches.length)printTargets.push({node:block.node,matches});
      }
      for(const link of article.querySelectorAll('button,a'))link.replaceWith(link.textContent);
      if(source==='original'&&typeof setupOverviewExtras==='function')setupOverviewExtras(article,p,true,changed);
      print.append(el('h2','',p.title),article);
      if(showAll||i===index)board.append(panelBody(p,i,panelNotes,changed));
    });
    preparePrint();
    root.append(board);
    if(source==='original')appendOverviewCredits(root);
    page.append(root,print);
  };
  function panelBody(current,panel,panelNotes,changed){
    const article=articleFor(current),targets=new Map();
    const identifiable=source==='current'||panelIds.get(current.id)===panel;
    for(const block of blocks(article)){
      if(!block.quote||!identifiable)continue;
      const {node,quote}=block;
      const matches=panelNotes.filter(n=>matchesBlock(n,block));
      const add=named(btn('ovMark',matches.length?String(matches.length):'',()=>annotate(block,null,panel,add),matches.length?null:'add'),
        T('Annotate paragraph','标注段落')+' · '+quote.slice(0,36));
      const wrap=node.localName==='table'?node.parentElement:node;
      wrap.classList.add('ovBlock');
      wrap.onclick=event=>{
        if(!state.marking||event.target.closest('button,a,input,select,textarea,label,[data-ov-interactive]')||!window.getSelection().isCollapsed)return;
        event.stopPropagation();
        annotate(block,matches[0],panel,add);
      };
      if(matches.length)wrap.dataset.kind=matches[0].kind;
      if(node.localName==='table')wrap.before(add);
      else wrap.append(add);
      const inline=el('span','ovInline');
      for(const n of matches){
        const edit=btn('',markLabel(n),()=>{if(state.marking)annotate(null,n,panel,edit)});
        edit.setAttribute('aria-disabled',!state.marking);
        edit.dataset.kind=n.kind;inline.append(edit);targets.set(n,edit);
      }
      if(matches.length){
        if(node.localName==='table')wrap.after(inline);
        else wrap.append(inline);
      }
    }
    if(source==='original'&&typeof setupOverviewExtras==='function')setupOverviewExtras(article,current,false,changed);
    const addComment=btn('ovPrimary',T('Add comment','添加评论'),()=>annotate(null,null,panel,addComment),'answer');
    addComment.disabled=!identifiable;
    addComment.dataset.ovFocus=panel+'-comment';
    const side=el('aside','ovAside',el('div','ovHead',el('h3','',T('Notes','批注')+' · '+panelNotes.length),
      addComment));
    if(!identifiable)side.append(el('p','',T('A unique panel ID is required to save notes.','面板 ID 缺失或重复，无法确认批注归属。')));
    else if(!panelNotes.length)side.append(el('p','ovEmpty',T('Click a paragraph to annotate it. Use + to add another note.',
      '点击段落即可添加或编辑标注。点击 + 追加一条。')));
    for(const n of panelNotes)side.append(noteCard(n,targets.get(n),addComment));
    [article.querySelectorAll('.ovMark'),article.querySelectorAll('.ovInline button'),side.querySelectorAll('.ovEdit')]
      .forEach((group,i)=>group.forEach((control,j)=>{control.dataset.ovFocus=[panel,i,j].join('-')}));
    const noteJump=btn('ovJump',T('Notes','批注')+' · '+panelNotes.length,()=>side.scrollIntoView({block:'start'}),'answer');
    const reading=el('div','ovReading',el('div','ovHead',el('h2','',current.title),noteJump),article);
    if(source==='current'&&panel===0&&all.length){
      const card=all.find(c=>c.topic===current.topic)||all.find(c=>selfRating(c)==='practice');
      if(card)reading.append(btn('ovPrimary',T('Practice','开始复练'),()=>startPractice(card),'practice'));
    }
    return el('section','ovBody',reading,side);
  }
})();
