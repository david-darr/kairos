import assert from 'node:assert/strict';
import { shell,createKip } from '../static/js/kipMesh.js';
import { AJAR_SHAPES,MASCOT_POSES,normalizeMascot } from '../static/js/mascot.js';
import { MATERIALS,EXTRAS,GLASSES,EYES } from '../static/js/kipParts.js';

for(const [j,shape] of AJAR_SHAPES.entries()){
  const {geo,surface}=shell(shape);
  assert.ok(surface(-15,1)>10&&surface(9,1)>10,shape);
  assert.equal(surface(30,40),0);
  const edges=new Map(),idx=geo.index.array;
  for(let i=0;i<idx.length;i+=3) for(let k=0;k<3;k++){
    const a=idx[i+k],b=idx[i+(k+1)%3],key=Math.min(a,b)*65536+Math.max(a,b);
    edges.set(key,(edges.get(key)||0)+(a<b?1:-1));
  }
  assert.ok([...edges.values()].every(n=>n===0),'open edge in '+shape);
  assert.ok(geo.attributes.normal.array.every(Number.isFinite));
  for(const texture of MATERIALS){
    const look=normalizeMascot({version:4,character:'ajar',color:'#D9B260',texture,shape,eyes:EYES[j%EYES.length],
      glasses:GLASSES[j%GLASSES.length],extra:EXTRAS[j%EXTRAS.length],eyeFinish:'glass',pointFinish:'plush',trimFinish:'clay'});
    assert.equal(look.eyeFinish,'glass');
    const model=createKip(look,look.color,false);
    assert.equal(model.eyes[0].open.children[0].material.clearcoat,1);
    assert.ok(model.dot.children.length);
    for(const pose of MASCOT_POSES){
      model.pose(pose,.28,1,.15,.55);model.scene.updateMatrixWorld();
      model.scene.traverse(o=>assert.ok(o.matrixWorld.elements.every(Number.isFinite)));
      assert.equal(model.dot.visible,true);
      assert.ok(model.feet.every(foot=>foot.visible===(pose==='walk')));
      if(pose==='sleeping')assert.ok(model.eyes.every(e=>e.shut.visible));
    }
    model.dispose();
  }
}
console.log('Closed meshes and poses passed for',AJAR_SHAPES.length,'shapes x',MATERIALS.length,'materials x',MASCOT_POSES.length,'poses');
