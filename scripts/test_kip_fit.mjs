import assert from 'node:assert/strict';
import {AJAR_SHAPES,MASCOT_POSES} from '../static/js/mascot.js';
import {MATERIALS,GLASSES,EXTRAS,EYES} from '../static/js/kipParts.js';
import {createKip} from '../static/js/kipMesh.js';
import {createLookHistory} from '../static/js/botsLookDialog.js';
import {buildPayload,emptyDraft,lookOf} from '../static/js/botsCreateModel.js';
let models=0,poses=0;
for (const shape of AJAR_SHAPES) for(const texture of MATERIALS) {
  for(let i=0;i<EXTRAS.length;i++){
    const glasses=GLASSES[i%GLASSES.length],extra=EXTRAS[i],eyes=EYES[i%EYES.length];
    const spec={version:4,character:'ajar',shape,texture,extra,eyes,glasses,color:'#B9D2E3'};
    const model=createKip(spec,spec.color,false);models++;
    assert.equal(model.extra.children.length>0,extra!=='none');
    assert.equal(model.lensGroup.children.length>0,glasses!=='none');
    for(const part of [model.extra,model.lensGroup]){
      for(const obj of part.children){
        assert.ok(obj.geometry.attributes.position.array.every(Number.isFinite));
        assert.equal(obj.material.roughness,model.skin.material.roughness);
      }
    }
    for(const [j,state] of MASCOT_POSES.entries()){
      model.pose(state,.73,j*.67-.9,Math.sin(j)*.8,.63);
      model.scene.updateMatrixWorld(true);
      assert.equal(model.dot.parent,model.head);
      const point=model.head.worldToLocal(model.dot.getWorldPosition(model.dot.position.clone()));
      assert.ok(point.distanceTo({x:30,y:40,z:0})<1e-5);
      poses++;
    }
    const hist=createLookHistory(spec);
    hist.set({...spec,trimFinish:'glass',eyeFinish:'clay',pointFinish:'fluffy'});
    hist.undo();assert.deepEqual(hist.value,spec);hist.redo();
    const draft=emptyDraft({name:'Scout',avatar:lookOf(hist.value)});
    assert.deepEqual(buildPayload(draft,{advanced:false}).profile.avatar,hist.value);
    model.dispose();
  }
}
console.log('PASS',models,'models,',poses,'rotated poses with fixed point and material/save checks');
