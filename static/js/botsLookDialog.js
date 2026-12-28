import * as M from './mascot.js';
import * as P from './kipParts.js';

const dimensions=P.MATERIALS;
export const choices={
  shape:[M.AJAR_SHAPES,M.AJAR_SHAPE_NAMES],texture:[P.TEXTURES,P.TEXTURE_NAMES],
  eyes:[P.EYES,P.EYE_NAMES],glasses:[P.GLASSES,P.GLASSES_NAMES],extra:[P.EXTRAS,P.EXTRA_NAMES]
};
export function element(tag,cls='',text=''){
  const node=document.createElement(tag);node.className=cls;
  if(text)node.textContent=text;
  return node;
}
export function button(label,click,cls=''){
  const b=element('button',cls,label);b.type='button';b.addEventListener('click',click);return b;
}
function select(title,options,value,action){
  const input=element('select','kb-select');input.setAttribute('aria-label',title);
  for(const [id,text] of options)input.add(new Option(text,id));
  input.value=value;input.onchange=()=>action(input.value);return input;
}
export function createLookHistory(initial){
  const first=M.toAjarSpec(initial),stack=[first];
  let index=0;
  return {
    get value(){return {...stack[index]};},
    get back(){return index>0;},get forward(){return index<stack.length-1;},
    get dirty(){return JSON.stringify(first)!==JSON.stringify(stack[index]);},
    set(next){
      const clean=M.toAjarSpec(next);
      if(JSON.stringify(clean)===JSON.stringify(stack[index]))return;
      stack.splice(index+1);stack.push(clean);index++;
      if(stack.length>80){stack.splice(1,1);index--;}
    },
    undo(){if(index)index--;},redo(){if(index+1<stack.length)index++;},
    reset(){this.set(first);}
  };
}
export function previewButton(initial,onChange,{kip=false,size=210,exporter}={}){
  let spec=M.toAjarSpec(initial);
  const root=element('div','kb-mini');
  const face=M.createMascot({spec,size,followPointer:true});
  face.setAttribute('turnable','');
  const edit=button('Edit look',()=>openLookDialog(spec,next=>{
    return Promise.resolve(onChange({...next})).then(()=>set(next));
  },{kip,exporter}),'kb-action kb-edit');
  root.append(face,edit);
  function set(next){spec=M.toAjarSpec(next);face.setAttribute('spec',JSON.stringify(spec));}
  return {root,set,face};
}
const pick=arr=>arr[Math.floor(Math.random()*arr.length)];
const tabs={shape:'Body',texture:'Style',eyes:'Eyes',glasses:'Eyewear',extra:'Extras'};
const motionNames={needs:'Needs attention',open:'Open',carry:'Carry',walk:'Walk'};
const capital=s=>s[0].toUpperCase()+s.slice(1);
export function openLookDialog(initial,onSave,{kip=false,exporter}={}){
  const store=createLookHistory(initial),colors=kip?['ink',...P.KIP_COLORS]:P.AJAR_COLORS;
  const dlg=element('dialog','kb-dialog kb-look');
  dlg.setAttribute('aria-label','Edit look');
  const head=element('header','kb-header'),footer=element('footer','kb-footer');
  const body=element('div','kb-body'),left=element('div','kb-stage'),right=element('div','kb-right');
  const box=element('div','kb-canvas'),notes=element('div','kb-note'),transport=element('div','kb-row');
  const bar=element('div','kb-tabs'),panel=element('div','kb-scroll');
  let tab='shape',pose='idle',angle=0,busy=false,live,manual=P.MATERIAL_KEYS.some(k=>store.value[k]),paused=false;
  const close=()=>{if(!busy)dlg.close();};
  const x=button('×',close,'kb-icon');x.setAttribute('aria-label','Close editor');
  const undo=button('Undo',()=>{manual=false;store.undo();refresh();},'kb-quiet');
  const redo=button('Redo',()=>{manual=false;store.redo();refresh();},'kb-quiet');
  head.append(element('h2','','Edit look'),undo,redo,x);
  const poseMenu=select('Preview motion',M.MASCOT_POSES.map(id=>[id,motionNames[id]||capital(id)]),pose,id=>{pose=id;renderFace();});
  const pause=button('Pause',()=>{paused=!paused;live.toggleAttribute('still',paused);pause.textContent=paused?'Play':'Pause';},'kb-action');
  const replay=button('Replay',()=>{paused=false;pause.textContent='Pause';renderFace();},'kb-action');
  transport.append(poseMenu,pause,replay);
  const slider=element('input','kb-turn');slider.type='range';slider.min=-180;slider.max=180;slider.value=0;
  slider.setAttribute('aria-label','Rotation in degrees');
  slider.oninput=()=>{angle=Number(slider.value);live.dispatchEvent(new CustomEvent('kip-turn',{detail:angle*Math.PI/180}));};
  const faceFront=button('Front view',()=>{angle=0;slider.value=0;live.dispatchEvent(new CustomEvent('kip-turn',{detail:0}));},'kb-quiet');
  const spin=element('div','kb-row');spin.append(slider,faceFront);
  left.append(box,notes,spin,transport);
  const warning=element('p','kb-error');warning.setAttribute('role','alert');
  const reset=button('Reset',()=>{manual=false;store.reset();refresh();},'kb-quiet');
  const shuffle=button('Shuffle',()=>{
    const look=store.value;
    for(const [key,[values]] of Object.entries(choices))look[key]=pick(values);
    look.color=pick(colors);for(const field of P.MATERIAL_KEYS)delete look[field];
    manual=false;store.set(look);refresh();
  },'kb-action');
  const save=button('Save look',async()=>{
    if(busy)return;
    busy=true;save.disabled=true;
    try{await onSave(store.value);dlg.close();}
    catch{warning.textContent='Could not save the look. Your draft is still here.';}
    finally{busy=false;save.disabled=false;}
  },'kb-primary');
  const download=button('Export GLB',()=>exporter?.(store.value),'kb-quiet');
  footer.append(reset,shuffle,download,element('span','kb-flex'),button('Cancel',close,'kb-quiet'),save);
  bar.setAttribute('role','tablist');bar.setAttribute('aria-label','Appearance');
  panel.setAttribute('role','tabpanel');
  const actions={};
  for(const [key,label] of Object.entries(tabs)){
    const b=button(label,()=>{tab=key;panel.scrollTop=0;drawOptions();},'kb-tab');
    b.setAttribute('role','tab');actions[key]=b;bar.append(b);
  }
  bar.onkeydown=e=>{
    const keys=Object.keys(tabs),idx=keys.indexOf(tab);
    const n=({ArrowLeft:idx-1,ArrowRight:idx+1,Home:0,End:keys.length-1})[e.key];
    if(n==null)return;e.preventDefault();const target=actions[keys[(n+keys.length)%keys.length]];target.click();target.focus();
  };
  right.append(bar,panel);body.append(left,right);dlg.append(head,body,warning,footer);
  function renderFace(){
    const spec=store.value,three=dimensions.includes(spec.texture);
    const node=live=M.createMascot({spec,state:pose,followPointer:true});
    node.setAttribute('turnable','');node.setAttribute('aria-hidden','true');
    node.dataset.angle=String(angle*Math.PI/180);node.toggleAttribute('still',paused);
    node.addEventListener('kip-rotated',e=>{angle=Math.round(e.detail*180/Math.PI);slider.value=String(angle);});
    node.addEventListener('mascot-settled',()=>{pose='idle';poseMenu.value=pose;});
    node.addEventListener('kip-fallback',()=>{notes.textContent='WebGL unavailable. Showing a flat preview.';spin.hidden=true;});
    box.replaceChildren(node);spin.hidden=!three;
    notes.textContent=three?'Drag to rotate · Double-click to reset':P.TEXTURE_NAMES[spec.texture]+' · 2D';
    download.hidden=!exporter||!three;
  }
  function change(key,value){
    const next={...store.value,[key]:value};
    if(value==='match')delete next[key];
    store.set(next);refresh();
  }
  function drawOptions(){
    const old=document.activeElement?.dataset?.kb,scroll=panel.scrollTop;
    const spec=store.value;
    panel.replaceChildren();
    for(const [key,b] of Object.entries(actions)){
      b.setAttribute('aria-selected',String(key===tab));b.tabIndex=key===tab?0:-1;
    }
    panel.setAttribute('aria-label',tabs[tab]);
    function section(label,values,key){
      const names=choices[key][1];
      const grid=element('div','kb-grid');
      grid.setAttribute('role','group');grid.setAttribute('aria-label',label);
      panel.append(element('h3','kb-label',label),grid);
      for(const value of values){
        const b=button('',()=>change(key,value),'kb-tile');
        b.dataset.kb=key+'-'+value;b.setAttribute('aria-pressed',String(spec[key]===value));
        const example={...spec,[key]:value};
        if(key==='shape'||key==='texture')Object.assign(example,{extra:'none',glasses:'none',eyes:'pill'});
        if(key==='shape')example.texture='flat';
        if(key==='eyes')example.glasses='none';
        if(key==='texture')example.shape='round';
        if(key!=='texture'&&dimensions.includes(example.texture))example.texture='flat';
        const img=element('img');img.alt='';img.draggable=false;
        img.src=M.mascotUrl(example,'idle',key==='extra'?'':'iphone',true);
        b.append(img,element('span','',names[value]));grid.append(b);
      }
    }
    if(tab==='shape'){
      const styleLine=element('div','kb-row kb-current');
      const current=select('Body style',[...dimensions,...P.TEXTURES.filter(id=>!dimensions.includes(id))].map(id=>[id,P.TEXTURE_NAMES[id]]),spec.texture,v=>change('texture',v));
      current.dataset.kb='body-style';styleLine.append(element('span','kb-label','Style'),current);
      panel.append(styleLine);
      const row=element('div','kb-swatches');
      panel.append(element('h3','kb-label','Color'),row);
      for(const val of colors){
        const color=val==='ink'?'ink':val.slice(1).toLowerCase(),name=val==='ink'?'Ink':P.KIP_COLOR_NAMES[color];
        const b=button('',()=>change('color',val),'kb-swatch');b.title=name;b.dataset.kb='color-'+color;
        b.setAttribute('aria-label',name);b.setAttribute('aria-pressed',String(val===spec.color));
        b.style.setProperty('--sample','var('+P.bodyColorToken(color)+')');row.append(b);
      }
      section('Shape',M.AJAR_SHAPES,tab);
    }else if(tab==='texture'){
      section('3D materials',dimensions,tab);
      section('2D styles',P.TEXTURES.filter(t=>!dimensions.includes(t)),tab);
    }else section(tabs[tab],choices[tab][0],tab);
    if(dimensions.includes(spec.texture)){
      const label=element('label','kb-match'),toggle=element('input');toggle.type='checkbox';toggle.dataset.kb='match';
      toggle.checked=!manual;
      toggle.onchange=()=>{
        manual=!toggle.checked;
        const next=store.value;
        if(!manual)for(const k of P.MATERIAL_KEYS)delete next[k];
        store.set(next);refresh();
      };
      label.append(toggle,document.createTextNode('Match eyes, gold dot and accessories to body'));panel.append(label);
      if(manual){
        const group=element('div','kb-materials');
        P.MATERIAL_KEYS.forEach((key,i)=>{
          const title=['Eyes','Gold dot','Accessories'][i];
          const field=element('label','',title);
          const input=select(title+' finish',[['match','Match style'],...dimensions.map(v=>[v,P.TEXTURE_NAMES[v]])],spec[key]||'match',v=>change(key,v));
          input.dataset.kb=key;field.append(input);group.append(field);
        });panel.append(group);
      }
    }
    if(old)Array.from(panel.querySelectorAll('[data-kb]')).find(b=>b.dataset.kb===old)?.focus({preventScroll:true});
    panel.scrollTop=scroll;
  }
  function refresh(){
    if(P.MATERIAL_KEYS.some(k=>store.value[k]))manual=true;
    undo.disabled=!store.back;redo.disabled=!store.forward;reset.disabled=!store.dirty;
    renderFace();drawOptions();
  }
  dlg.addEventListener('cancel',e=>{e.preventDefault();close();});
  dlg.addEventListener('close',()=>dlg.remove(),{once:true});
  dlg.addEventListener('keydown',e=>e.stopPropagation());
  const parent=document.activeElement?.closest('.panel-dialog,dialog[open]') || document.body;
  parent.append(dlg);dlg.showModal();refresh();
  actions.shape.focus();
  return dlg;
}
