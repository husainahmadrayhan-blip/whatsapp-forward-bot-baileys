// Runs only in detached screenshot HTML. Existing values and live BDRIS stay intact.
module.exports = function fillPreviewNames(person) {
  const clean=v=>String(v??'').normalize('NFC').replace(/[\u200b-\u200d\ufeff]/g,'').replace(/\s+/g,' ').trim();
  const labelText=v=>clean(v).replace(/[():：]/g,' ').replace(/\s+/g,' ').trim();
  const split=(first,last,full)=>{
    if(clean(first)||clean(last))return [clean(first),clean(last)];
    const words=clean(full).split(' ').filter(Boolean);return [words[0]||'',words.slice(1).join(' ')];
  };
  const [bf,bl]=split(person.firstNameBn,person.lastNameBn,person.nameBn);
  const [ef,el]=split(person.firstNameEn,person.lastNameEn,person.nameEn);
  const fields=[
    {part:'প্রথম',lang:/বাংলা/,value:bf,id:'firstBn',domId:'personFirstNameBn'},
    {part:'শেষ',lang:/বাংলা/,value:bl,id:'lastBn',domId:'personLastNameBn'},
    {part:'প্রথম',lang:/ইংরেজি|ইংরেজী/,value:ef,id:'firstEn',domId:'personFirstNameEn'},
    {part:'শেষ',lang:/ইংরেজি|ইংরেজী/,value:el,id:'lastEn',domId:'personLastNameEn'}
  ];
  const matches=(text,f)=>/নাম/.test(text)&&text.includes(f.part)&&/অংশ/.test(text)&&f.lang.test(text);
  const isLabel=n=>fields.some(f=>matches(labelText(n.textContent),f));
  const empty=n=>!clean(n.textContent)&&!clean(n.value);
  const report={filled:[],alreadyFilled:[],missing:[],emptyJson:[],inline:[]};
  for(const field of fields){
    if(!field.value){report.emptyJson.push(field.id);continue;}
    const rendered=document.querySelector('[data-preview-name="'+field.id+'"]');
    if(rendered&&clean(rendered.textContent)){report.alreadyFilled.push(field.id);continue;}
    // ID-bearing values need no label/layout assumptions.
    let target=document.getElementById(field.domId);
    if(target&&/^(INPUT|TEXTAREA)$/.test(target.tagName))target=null;
    const labels=[...document.querySelectorAll('td,th,dt,label,span,div,strong,b,p')]
      .filter(el=>matches(labelText(el.textContent),field)&&labelText(el.textContent).length<100)
      .filter(el=>![...el.children].some(child=>matches(labelText(child.textContent),field)))
      .sort((a,b)=>Number(!!b.getBoundingClientRect?.().width)-Number(!!a.getBoundingClientRect?.().width));
    let fallbackLabel=null;
    for(const label of labels){
      if(target)break;
      fallbackLabel ||= label;
      const row=label.closest('tr');
      if(row){
        const cells=[...row.children].filter(el=>/^(TD|TH)$/.test(el.tagName));
        const index=cells.findIndex(el=>el===label||el.contains(label));
        if(index>=0&&cells[index+1]&&!isLabel(cells[index+1]))target=cells[index+1];
      }
      // Nested label spans are common. Walk through wrappers rather than
      // stopping at the first sibling (which may be another label/colon).
      for(let node=label,depth=0;!target&&node&&depth<4;node=node.parentElement,depth++){
        const sibling=node.nextElementSibling;
        if(sibling&&!isLabel(sibling)&&!/^\s*[:：]\s*$/.test(sibling.textContent||''))target=sibling;
        if(node===row)break;
      }
    }
    if(target&&!empty(target)){report.alreadyFilled.push(field.id);continue;}
    if(!target&&fallbackLabel){
      target=document.createElement('span');
      fallbackLabel.appendChild(target);report.inline.push(field.id);
    }
    if(!target){report.missing.push(field.id);continue;}
    const valueNode=document.createElement('span');valueNode.textContent=field.value;
    valueNode.setAttribute('data-preview-name',field.id);
    valueNode.style.cssText='display:inline-block!important;visibility:visible!important;opacity:1!important;color:#111!important;font-size:14px!important;font-family:BDRISPreviewBangla,Nirmala UI,sans-serif!important;font-weight:600!important;line-height:1.5!important;white-space:normal!important;min-height:21px!important;';
    if(report.inline.includes(field.id))valueNode.style.marginLeft='12px';
    // Snapshot computed CSS can freeze an empty value at 0x0 / display:none.
    // Adding text alone then remains invisible. Restore usable value geometry.
    for(const [key,value] of Object.entries({display:/^(TD|TH)$/.test(target.tagName)?'table-cell':'inline-block',visibility:'visible',opacity:'1',height:'auto','min-height':'21px','max-height':'none',overflow:'visible',color:'#111','font-size':'14px'}))target.style.setProperty(key,value,'important');
    if(!target.getBoundingClientRect?.().width){target.style.setProperty('width','auto','important');target.style.setProperty('min-width','100px','important');}
    target.appendChild(valueNode);report.filled.push(field.id);
  }
  return report;
};
