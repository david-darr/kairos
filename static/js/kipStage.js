import { softwareStage } from './kipSoftware.js';
import * as T from '../vendor/three/three.module.js';
import { createKip } from './kipMesh.js';

// All live Kips share one GPU context. Small, still roster images stay in the SVG cache.
let noGPU=false,renderer, frame=0, last=0;
const stages=new Set();
function device(){
  if(renderer)return renderer;
  const r=new T.WebGLRenderer({alpha:true,antialias:true,powerPreference:'low-power'});
  r.setClearColor(0,0);
  r.shadowMap.enabled=true;
  r.shadowMap.type=T.PCFShadowMap;
  r.domElement.addEventListener('webglcontextlost',()=>{for(const s of stages)s.show(false);});
  r.domElement.addEventListener('webglcontextrestored',()=>{for(const s of stages)s.dirty=true;});
  return renderer=r;
}
function tick(now){
  frame=0;
  if(document.hidden||!stages.size)return;
  if(now-last>=31){
    last=now;
    for(const item of stages){
      if(item.host.hasAttribute('data-offscreen'))continue;
      try {item.draw(now);} catch(error) {item.dispose();item.host.dispatchEvent(new Event('kip-fallback'));console.warn('Kip 3D unavailable',error);}
    }
  }
  if(stages.size)frame=requestAnimationFrame(tick);
}
function wake(){if(!frame&&stages.size)frame=requestAnimationFrame(tick);}
if(typeof document!=='undefined')document.addEventListener('visibilitychange',wake);

export function mount(host,spec,bodyColor){
  let gpu;
  if(!noGPU)try{gpu=device();}catch{noGPU=true;}
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
  let cpu,lastCPU=-Infinity,held=0;
  if(!ctx)throw new Error('No drawing context');
  const model=createKip(spec,bodyColor,!!gpu&&host.clientWidth>100);
  const key=model.scene.children.find(o=>o.isDirectionalLight);
  key.castShadow=host.clientWidth>120;
  Object.assign(key.shadow.camera,{left:-80,right:80,bottom:-80,top:80,near:1,far:300});
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.normalBias=.55;
  model.head.traverse(o=>{if(o.isMesh&&!o.geometry.attributes.tip){o.castShadow=true;o.receiveShadow=true;}});
  const svg=host.querySelector('svg.ajar');
  canvas.className='kip-model';
  canvas.setAttribute('aria-hidden','true');
  canvas.style.cssText='width:100%;height:100%;display:none;vertical-align:top';
  host.append(canvas);
  const canTurn=host.hasAttribute('turnable');
  if(canTurn)canvas.style.cssText+=';touch-action:none;cursor:grab';
  let drag,spin=Number(host.dataset.angle)||0,tilt=0,targetX=0,targetY=0,x=0,y=0,pose='',start=0,priorStill=false;
  const abort=new AbortController(),opts={signal:abort.signal};
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const show=on=>{canvas.style.display=on?'block':'none';svg.style.display=on?'none':'';};
  function reset(){spin=tilt=targetX=targetY=0;host.dispatchEvent(new CustomEvent('kip-rotated',{detail:0}));item.dirty=true;}
  if(canTurn){
    host.addEventListener('kip-turn',event=>{if(Number.isFinite(event.detail))item.rotate(event.detail);},opts);
    canvas.addEventListener('pointerdown',e=>{
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,spin,tilt};
      canvas.setPointerCapture(e.pointerId);canvas.style.cursor='grabbing';
    },opts);
    canvas.addEventListener('lostpointercapture',()=>{drag=null;canvas.style.cursor='grab';},opts);
    canvas.addEventListener('dblclick',reset,opts);
  }
  if(canTurn||host.hasAttribute('follow-pointer')){
    canvas.addEventListener('pointermove',e=>{
      const box=canvas.getBoundingClientRect();
      if(drag){
        spin=drag.spin+(e.clientX-drag.x)*5/box.width;
        tilt=T.MathUtils.clamp(drag.tilt+(e.clientY-drag.y)*3/box.height,-1.2,1.2);
        targetX=targetY=0;
        host.dispatchEvent(new CustomEvent('kip-rotated',{detail:Math.atan2(Math.sin(spin),Math.cos(spin))}));
      }else if(!reduced.matches){
        targetX=((e.clientX-box.left)/box.width-.5)*.83;
        targetY=((e.clientY-box.top)/box.height-.5)*.54;
      }
      item.dirty=true;
    },opts);
    canvas.addEventListener('pointerleave',()=>{targetX=targetY=0;item.dirty=true;},opts);
  }
  const item={host,show,dirty:true,reset,
    rotate(angle){spin=angle;tilt=targetX=targetY=0;item.dirty=true;},
    draw(now){
      const px=host.clientWidth;
      if(!px)return;
      const software=!gpu||gpu.getContext().isContextLost();
      if(software&&!item.dirty&&now-lastCPU<65)return;
      const size=Math.min(software?300:1024,Math.max(84,Math.round(px*Math.min(devicePixelRatio,2))));
      const still=reduced.matches||host.hasAttribute('still');
      if(!item.dirty&&still&&priorStill&&pose===host.state&&canvas.width===size)return;
      if(pose!==host.state){start=now;pose=host.state;held=0;}else if(priorStill&&!still)start=now-held*1000;
      priorStill=still;item.dirty=false;
      if(canvas.width!==size)canvas.width=canvas.height=size;
      if(!software&&gpu.domElement.width!==size)gpu.setSize(size,size,false);
      const t=still?(reduced.matches?(pose==='success'?.3:0):held):(now-start)/1000;
      held=t;
      x=still?0:x+(targetX-x)*.17;y=still?0:y+(targetY-y)*.17;
      const css=pose==='speaking'||pose==='listening'?getComputedStyle(host):null;
      const level=css?Math.max(...['--word','--level'].map(k=>parseFloat(css.getPropertyValue(k))||0)):0;
      model.pose(pose,t,spin+x+(still?0:.075*Math.sin(t*1.5)),tilt+y,level,still);
      if(software){
        cpu ||= softwareStage(ctx);
        cpu(model,size);lastCPU=now;
      }else{
        gpu.render(model.scene,model.camera);
        ctx.clearRect(0,0,size,size);ctx.drawImage(gpu.domElement,0,0);
      }
      if(canvas.style.display!=='block')show(true);
    },
    dispose(){
      if(!stages.delete(item))return;
      abort.abort();show(false);canvas.remove();model.dispose();key.shadow.dispose();
      if(!stages.size)gpu?.renderLists.dispose();
    }
  };
  stages.add(item);wake();
  return item;
}
