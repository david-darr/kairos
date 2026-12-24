// Model space: origin at the body's centre, Y upwards, Z facing the visitor.
import * as T from '../vendor/three/three.module.js';
import { shapeDistance } from './kip.js';

const fields = new Map();
function outline(shape,x,y) {
  if (shape==='round') return 44-Math.hypot(x,y);
  if (shape==='squircle') return 30-Math.hypot(Math.max(0,Math.abs(x)-13),Math.max(0,Math.abs(y)-13));
  if (shape==='tall') return 37-Math.hypot(x,Math.max(0,Math.abs(y)-11));
  return -shapeDistance(shape,70+x,76-y);
}

// Solve for a rounded volume over each outline. Cut the cylindrical notch through
// both faces. Use one shared perimeter and mirrored triangles for a closed mesh.
export function shell(shape) {
  if (fields.has(shape)) return fields.get(shape);
  const n=101,h=1.4,c=50, size=n*n;
  const mask=new Float32Array(size), depth=new Float32Array(size);
  for(let i=0;i<size;i++){
    const x=(i%n-c)*h,y=(Math.floor(i/n)-c)*h;
    const d=outline(shape,x,y);
    mask[i]=Math.min(d,Math.hypot(x-30,y-40)-20);
    depth[i]=Math.max(0,d*(80-d));
  }
  // Round the joins without flattening the centre of the face.
  for(let pass=0;pass<34;pass++) for(let i=n;i<size-n;i++){
    if(depth[i]>0) depth[i]=(depth[i-1]+depth[i+1]+depth[i-n]+depth[i+n]+4*h*h)*.25;
  }
  for(let i=0;i<size;i++){
    const edge=Math.max(0,Math.min(1,mask[i]/13));
    const x=(i%n-c)*h,y=(Math.floor(i/n)-c)*h;
    const radius=shape==='round'?Math.max(0,44*44-x*x-y*y):depth[i];
    const bite=Math.max(0,Math.min(1,(Math.hypot(x-30,y-40)-20)/10));
    depth[i]=shape==='round'?Math.sqrt(radius*bite*(2-bite)):Math.sqrt(depth[i]*edge*(2-edge))*.95;
  }
  const vertices=[],indices=[],known=new Map();
  function vertex(i,side,j=i) {
    const key=i+size*j+side*size*size;
    if(known.has(key)) return known.get(key);
    const t=i===j?0:mask[i]/(mask[i]-mask[j]);
    const x=i%n+(j%n-i%n)*t, y=Math.floor(i/n)+(Math.floor(j/n)-Math.floor(i/n))*t;
    const index=vertices.length/3;
    vertices.push((x-c)*h,(y-c)*h,depth[i]*side);
    known.set(key,index);
    return index;
  }
  function triangle(a,b,d) {
    const points=[a,b,d];
    if(!points.some(i=>mask[i]>0))return;
    for(const sign of [1,-1]){
      const poly=[];
      for(let k=0;k<3;k++){
        const i=points[k],j=points[(k+1)%3];
        if(mask[i]>0) poly.push(vertex(i,sign));
        if((mask[i]>0)!==(mask[j]>0)) poly.push(mask[i]>0?vertex(i,0,j):vertex(j,0,i));
      }
      if(sign<0) poly.reverse();
      for(let k=2;k<poly.length;k++) indices.push(poly[0],poly[k-1],poly[k]);
    }
  }
  for(let y=0;y<n-1;y++)for(let x=0;x<n-1;x++){
    const i=y*n+x;
    triangle(i,i+1,i+1+n);triangle(i,i+1+n,i+n);
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
  geo.setIndex(indices);geo.computeVertexNormals();
  geo.userData.shared=true;
  function surface(x,y) {
    const u=c+x/h,v=c+y/h,i=Math.floor(u)+n*Math.floor(v),a=u%1,b=v%1;
    return (1-b)*((1-a)*depth[i]+a*depth[i+1])+b*((1-a)*depth[i+n]+a*depth[i+n+1]);
  }
  const result={geo,surface};
  fields.set(shape,result);
  return result;
}

// Tapered, combed tufts rooted on the actual surface. Only the tips bend.
function coat(mesh,material,length,count,clock,face=false) {
  const g=mesh.geometry,p=g.attributes.position,normal=g.attributes.normal;
  const verts=[],colors=[],weights=[];
  const v=new T.Vector3(),n=new T.Vector3(),t=new T.Vector3();
  let seed=1847;
  const rand=()=> (seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296;
  const base=material.color;
  for(let k=0;k<count;k++){
    const i=Math.floor(rand()*p.count);
    n.fromBufferAttribute(normal,i);v.fromBufferAttribute(p,i);
    // Ease fibres down at each eye socket, leaving the bridge and cheeks fuzzy.
    const gap=Math.hypot((Math.abs(v.x+3)-12)/8.5,v.y/15);
    const taper=face&&v.z>0?T.MathUtils.smoothstep(gap,.65,1.52):1;
    if(taper<.04)continue;
    t.set(rand()-.5,rand()-.5,rand()-.5).cross(n).normalize();
    const w=(.13+.33*rand())*Math.min(1,length/2), l=length*(.55+.6*rand())*taper;
    const shade=.64+rand()*.52;
    v.addScaledVector(t,(rand()-.5)*2).addScaledVector(new T.Vector3().crossVectors(n,t),(rand()-.5)*2).addScaledVector(n,-.14);
    verts.push(v.x-t.x*w,v.y-t.y*w,v.z-t.z*w,v.x+t.x*w,v.y+t.y*w,v.z+t.z*w);
    v.addScaledVector(n,l).addScaledVector(t,l*(rand()-.5)*.8);
    verts.push(v.x+.12*l*Math.sin(v.y*.3),v.y-l*.26,v.z);
    for(const m of [.75,.75,1.22])colors.push(base.r*m*shade,base.g*m*shade,base.b*m*shade);
    weights.push(0,0,l);
  }
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(verts,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  geometry.setAttribute('tip',new T.Float32BufferAttribute(weights,1));
  const mat=new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide});
  mat.onBeforeCompile=shader=>{
    shader.uniforms.sway=clock;
    shader.vertexShader='uniform float sway; attribute float tip;\n'+shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\n transformed.x += tip*sway*(.8+.2*sin(position.y*.35));');
  };
  mesh.add(new T.Mesh(geometry,mat));
}

export function createKip(spec,bodyColor,detail=true) {
  const scene=new T.Scene(),rig=new T.Group(),head=new T.Group(),clock={value:0};
  scene.add(rig);rig.add(head);
  const style=spec.texture;
  const choose=key=>spec[key]||style;
  const eyesStyle=choose('eyeFinish'),pointStyle=choose('pointFinish'),trimStyle=choose('trimFinish');
  function paint(color,kind=style,role='body'){
    const glass=kind==='glass', wool=kind==='fluffy'||kind==='plush';
    return new T.MeshPhysicalMaterial({color,roughness:glass?.12:wool?.97:kind==='clay'?.84:role==='eyes'?.19:.52,
      clearcoat:glass?1:wool?0:kind==='clay'?.03:.28,clearcoatRoughness:.24,
      metalness:role==='point'&&!wool&&kind!=='clay'?.28:0,
      sheen:wool?.8:0,sheenColor:new T.Color(color),sheenRoughness:.8,
      transparent:glass&&role!=='eyes',opacity:glass&&role!=='eyes'?.59:1,depthWrite:!glass||role==='eyes',
      side:glass?T.DoubleSide:T.FrontSide});
  }
  const ink=paint(new T.Color(bodyColor).getHSL({}).l<.32?0xfff1d6:0x241913,eyesStyle,'eyes');
  const body=paint(bodyColor),gold=paint(0xffba37,pointStyle,'point'),trim=paint(0xe9ab49,trimStyle);
  const dark=paint(0x493248,trimStyle),red=paint(0xbd5547,trimStyle),white=paint(0xfff5db,trimStyle);
  const {geo,surface}=shell(spec.shape);
  function put(parent,geometry,mat,x=0,y=0,z=0){
    const o=new T.Mesh(geometry,mat);parent.add(o);o.position.set(x,y,z);return o;
  }
  function oval(parent,mat,x,y,z,w,h,d){
    const o=put(parent,new T.SphereGeometry(1,detail?28:16,detail?18:10),mat,x,y,z);
    o.scale.set(w,h,d);return o;
  }
  function tube(parent,mat,points,r,loop=false){
    const curve=new T.CatmullRomCurve3(points.map(a=>new T.Vector3(...a)),loop);
    return put(parent,new T.TubeGeometry(curve,Math.max(12,points.length*4),r,8,loop),mat);
  }
  const skin=put(head,geo,body);
  const dot=put(head,new T.SphereGeometry(8.4,36,24),gold,30,40,0);
  if(style==='fluffy'||style==='plush')coat(skin,body,style==='fluffy'?4.6:1.7,detail?54000:11000,clock,true);
  if(pointStyle==='fluffy'||pointStyle==='plush')coat(dot,gold,pointStyle==='fluffy'?2.3:1,detail?4000:950,clock);
  if(pointStyle==='glass')oval(dot,paint(0xffa414,'soft3d'),0,0,0,5.4,5.4,5.4);
  const eyes=[],feet=[];
  // Sample the actual cut mesh instead of assuming a 44-unit sphere.
  const rim=(dx,dy,ox=0,oy=0)=>{
    let d=0;
    for(let i=1;i<67;i+=.5)if(surface(ox+i*dx,oy+i*dy)>1)d=i;
    return d;
  };
  const left=rim(-1,0),right=rim(1,0),bottom=rim(0,-1);
  const top=rim(0,1,-10,0),width=(left+right)/2;
  const nap=style==='fluffy'?3.6:style==='plush'?1.4:0;
  const faceWidth=Math.min(left,right);
  const spacing=Math.min(12,faceWidth*.36);
  const centre=-Math.min(3,faceWidth*.07);
  const frameDepth=(x,y)=>Math.max(surface(x,y)+nap+2.4,
    surface(centre+(x<centre?-spacing:spacing),1)+7-.009*(x-centre)**2);
  const lensGroup=new T.Group();head.add(lensGroup);
  const facePoint=(x,y)=>[x,y,frameDepth(x,y)];
  const browHeight=['wide','pill','determined','bright'].includes(spec.eyes)?14.6:11;
  for(const side of [-1,1]){
    const x=side*spacing+centre;
    const eye=new T.Group();head.add(eye);
    const [w,h]=({round:[8,8],wide:[7,14],small:[4,4],curious:side<0?[5,5]:[9,9],robotic:[9,3.5],level:[7,4],sleepy:[7,3]})[spec.eyes]||[5.7,12];
    const open=new T.Group();eye.add(open);
    const depth=eyesStyle==='glass'?4:eyesStyle==='clay'?2:3;
    const lens=oval(open,ink,0,0,0,w,h,depth);
    if(spec.eyes==='pill'||spec.eyes==='wide'||spec.eyes==='determined'){
      lens.geometry.dispose();
      lens.geometry=new T.CapsuleGeometry(w,2*(h-w),8,24);
      lens.scale.set(1,1,depth/w);
    }
    if(eyesStyle==='fluffy') {
      const nap=paint(ink.color,'fluffy','eyes');
      nap.sheen=1;nap.sheenColor.set(0x65483c);
      lens.material=nap;
    }
    if(spec.eyes==='robotic'){lens.geometry.dispose();lens.geometry=new T.BoxGeometry(2,2,1);}
    if(spec.eyes==='determined')open.rotation.z=side*.28;
    if(spec.eyes==='bright'||eyesStyle==='glass'||eyesStyle==='soft3d')oval(open,white,-w*.25,h*.44,depth*.88,w*.23,w*.24,.46);
    if(eyesStyle==='plush'){
      for(let i=-4;i<=4;i++){
        const y=i*h/5,r=Math.sqrt(1-(i/5)**2);
        tube(open,ink,[[-w*r,y-.4,0],[0,y,depth*r],[w*r,y+.4,0]],.54);
      }
    }
    const shut=tube(eye,ink,[[-6,0,0],[0,-1,1],[6,0,0]],1.7);
    const happy=tube(eye,ink,[[-6,-2,0],[0,3,1],[6,-2,0]],1.9);
    eyes.push({eye,open,shut,happy,x});
    feet.push(oval(head,body,side*15,-44,4,9,6,9));
    const glasses=spec.glasses;
    if(glasses!=='none'&&glasses!=='visor'&&(glasses!=='monocle'||side===1)){
      const frame=glasses==='shades'?dark:trim;
      const rx=spacing-1.25,ry=browHeight;
      const power=glasses==='square'?.24:glasses==='frames'||glasses==='shades'?.48:1;
      const curve=v=>Math.sign(v)*Math.pow(Math.abs(v),power);
      const contour=Array.from({length:32},(_,i)=>{
        const a=i*Math.PI/16;
        const y=1+ry*curve(Math.sin(a));
        return facePoint(x+rx*curve(Math.cos(a)),glasses==='half'?Math.min(1,y):y);
      });
      tube(lensGroup,frame,contour,1.35,true);
      if(glasses==='shades')oval(lensGroup,dark,x,1,frameDepth(x,1)+1,rx,ry,1.6);
      if(glasses==='monocle'){
        tube(lensGroup,trim,[facePoint(x+rx,1),facePoint(x+rx+2,-9),facePoint(x+rx,-21)],.62);
      }else {
        const ear=side*(side<0?left:right);
        tube(lensGroup,frame,[facePoint(x+side*rx,1),[ear*.9,2,surface(ear*.85,2)+nap+4],[ear+side*(nap+1),1,1],[ear*.98,-2,-7]],1.05);
      }
    }
  }
  if(spec.glasses==='visor'){
    const lens=paint(0x526789,trimStyle);
    lens.transparent=true;lens.opacity=.6;
    oval(lensGroup,lens,centre,1,frameDepth(centre,1)+1,spacing*2.27,browHeight+1,4);
    tube(lensGroup,trim,[-1,-.55,0,.55,1].map(k=>facePoint(centre+spacing*2*k,browHeight-4*k*k)),1.6);
  }else if(!['none','monocle'].includes(spec.glasses)){
    tube(lensGroup,trim,[facePoint(centre-2,2),facePoint(centre,3),facePoint(centre+2,2)],1.3);
  }
  const sideZ=surface(-3,-19);
  const mouth=oval(head,ink,-3,-19,sideZ+1,5,3,2);
  const extra=new T.Group();head.add(extra);
  const ball=(...args)=>oval(extra,...args);
  const cap=Math.min(.96,width/42);
  const capX=-Math.min(12,left*.27),capY=top-1+nap*.45;
  const collarY=-Math.min(bottom*.7,33);
  const collarZ=surface(0,collarY)+nap;
  const collarLeft=rim(-1,0,0,collarY),collarRight=rim(1,0,0,collarY);
  const collarWidth=(collarLeft+collarRight)*.5+nap;
  const sideFit=left+nap;
  const accent=paint(0x79ac75,trimStyle);
  switch(spec.extra){
    case 'beanie':
      extra.position.set(capX,capY,Math.max(5,surface(capX,capY)*.75));extra.scale.setScalar(cap);
      ball(red,0,3,0,22,13,23);ball(white,-4,17,0,5,5,5);ball(trim,0,0,0,24,4,25);break;
    case 'crown':
      extra.position.set(capX,capY,Math.max(5,surface(capX,capY)*.75));extra.scale.setScalar(cap);
      put(extra,new T.CylinderGeometry(18,17,8,28),trim,0,2,0);
      for(let i=0;i<7;i++)put(extra,new T.ConeGeometry(7,12,8),trim,14*Math.cos(i*.898),11,14*Math.sin(i*.898));break;
    case 'wizard':
      extra.position.set(capX,capY,Math.max(5,surface(capX,capY)*.75));extra.scale.setScalar(cap);
      put(extra,new T.ConeGeometry(20,29,24),dark,-4,14,0).rotation.z=.26;
      ball(trim,0,0,0,24,3,25);break;
    case 'halo':put(extra,new T.TorusGeometry(Math.min(width*.49,20),1.8,10,52),trim,capX,Math.min(59,top+10),0).rotation.x=1.33;break;
    case 'headphones':
      tube(extra,dark,[[-sideFit,0,0],[-left*.8,top*.8,-8],[capX,top+4+nap,-6],[right*.8,top*.64,-12],[right+nap,0,0]],2.8);
      for(const sign of [-1,1]){
        const ear=sign*((sign<0?left:right)+nap);
        ball(dark,ear,0,0,7,14,12);ball(trim,ear+sign*5,0,0,4,10,9);
      }break;
    case 'bowtie':
      for(const sign of [-1,1])ball(red,sign*9,collarY,collarZ+2,10,7,4).rotation.z=sign*.3;
      ball(trim,0,collarY,collarZ+5,5,5,4);break;
    case 'scarf':
      tube(extra,red,Array.from({length:40},(_,i)=>{
        const a=i*Math.PI/20,x=(collarRight-collarLeft)/2+collarWidth*Math.cos(a);
        return [x,collarY,Math.sign(Math.sin(a))*(surface(x,collarY)+nap)];
      }),4.6,true);
      ball(red,-collarWidth*.5,collarY-9,surface(-collarWidth*.5,collarY)+nap+2,5,13,4).rotation.z=-.42;break;
    case 'cape':
      ball(red,0,-bottom*.39,-surface(0,0)+4,Math.min(59,width+7),bottom*.8,7);break;
    case 'backpack':
      ball(dark,-left*.44,-4,-surface(-left*.44,-4),left*.68,bottom*.62,12);
      ball(trim,-left,-10,-surface(-left*.44,-4)+5,8,12,7);break;
    case 'wings':
      for(const sign of [-1,1])for(let i=0;i<3;i++){
        const x=sign*Math.min(48,(sign<0?left:right)-2+i*1.6);
        ball(white,x,i*9-12,-6,13+i*2,6,6).rotation.z=sign*.48;
      }break;
    case 'rays':case 'laurel':
      for(let i=0;i<7;i++){
        const a=.18+i*.228,u=-Math.cos(a),v=Math.sin(a);
        const r=rim(u,v)+nap+(spec.extra==='laurel'?0:5);
        ball(trim,u*r,v*r,3,6,2.2,3).rotation.z=-a+(spec.extra==='laurel'?.83:0);
      }break;
    case 'quill':ball(trim,-rim(-1,0,0,10)-nap,10,6,6,top*.52,4).rotation.z=.33;break;
    case 'forelock':case 'sprig':
      for(const sign of [-1,1])ball(spec.extra==='sprig'?accent:trim,capX+sign*6,capY+4,6,5,Math.min(12,63-capY),5).rotation.z=-sign*.66;break;
  }
  // Flock trim in model units after baking the local radii into its geometry.
  if(trimStyle==='plush'||trimStyle==='fluffy'){
    for(const group of [extra,lensGroup])for(const obj of group.children){
      if(obj.material.transparent)continue;
      obj.geometry.scale(obj.scale.x,obj.scale.y,obj.scale.z);
      obj.scale.set(1,1,1);
      coat(obj,obj.material,(group===extra?1.4:.52)*(trimStyle==='plush'?.65:1),detail?1250:260,clock);
    }
  }
  const floor=oval(scene,new T.MeshBasicMaterial({color:0x221609,transparent:true,opacity:.22}),0,-55,-4,27,1.7,13);
  scene.add(new T.HemisphereLight(0xfff8ee,0xd5babc,1.25));
  for(const [x,y,z,power,color] of [[-68,90,95,2.05,0xfff4dc],[90,44,-55,2.35,0xc7dcff],[40,-24,70,.32,0xffddca]]){
    const light=new T.DirectionalLight(color,power);light.position.set(x,y,z);scene.add(light);
  }
  const camera=new T.PerspectiveCamera(30,1,1,600);
  camera.position.z=Math.max(265,(['wizard','beanie','crown'].includes(spec.extra)?(capY+cap*(spec.extra==='wizard'?30:22)+7)*4:265));
  function pose(state,t,yaw=0,pitch=0,level=0,still=false){
    const walk=state==='walk',think=state==='thinking',sleep=state==='sleeping',talk=state==='speaking',needs=state==='needs';
    const wave=Math.sin(t*3),step=Math.sin(t*4*Math.PI),bounce=state==='success'?Math.max(0,Math.sin(t*5))*11:0;
    const orbit=t*2.42,voice=talk?Math.max(level,.42+.32*Math.sin(17*t)):0;
    const blink=!still&&t%4.65>4.47;
    rig.rotation.set(pitch,yaw,0,'YXZ');
    head.rotation.set(sleep?.12:state==='open'?-.24:0,think?.12*Math.sin(orbit):0,
      sleep?-.17:state==='carry'?-.14:state==='listening'?.14:walk?.085*step:0);
    head.position.set(state==='error'?3*Math.sin(t*29)*Math.exp(-t*2):0,
      bounce+(walk?4*Math.abs(step):needs?3*Math.sin(t*8):sleep?0:1.4*Math.sin(2*t)),0);
    const stretch=1+.016*Math.sin(t*(sleep?1.5:2.4))+.004*bounce+.033*voice;
    head.scale.set(1/Math.sqrt(stretch),stretch,1/Math.sqrt(stretch));
    clock.value=still?0:.14*wave+.045*head.position.x+(walk?.23*step:0);
    for(const [i,{eye,open,shut,happy,x}] of eyes.entries()){
      const travel=spec.glasses==='none'?3:1;
      const u=x+(think?travel*Math.cos(orbit):0),v=1+(think?travel*Math.sin(orbit):0);
      eye.position.set(u,v,surface(u,v)+(eyesStyle==='clay'?.3:1.2));
      happy.visible=state==='success'||(spec.eyes==='smiling'&&!sleep&&!blink);
      shut.visible=!happy.visible&&(sleep||blink);open.visible=!happy.visible&&!shut.visible;
      eye.scale.y=needs?1.12:state==='error'?.74:1;
      feet[i].visible=walk;feet[i].position.y=-44+Math.max(0,(i?1:-1)*step)*7;
      feet[i].position.z=5+(i?1:-1)*step*9;
    }
    mouth.visible=talk||state==='open'||state==='error';mouth.scale.y=talk?1+voice*6:3;
    // A fixed point in head space. Never compensate for camera angle or movement.
    dot.position.set(30,40,0);
    dot.scale.setScalar(1+.18*voice+(think?.1*wave:needs?.14*Math.sin(t*8):0)+(state==='listening'?.14*Math.sin(t*7):0));
    floor.scale.x=27-head.position.y*.6;floor.material.opacity=.21-.008*head.position.y;
  }
  pose('idle',0);
  function dispose(){
    const resources=new Set([body,ink,gold,trim,dark,white,red,accent]);
    scene.traverse(o=>{if(o.isMesh){if(!o.geometry.userData.shared)resources.add(o.geometry);resources.add(o.material);}});
    resources.forEach(o=>o.dispose());
  }
  return {scene,camera,clock,pose,dispose,head,dot,eyes,skin,feet,extra,lensGroup};
}
