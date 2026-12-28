// Small CPU rasterizer for WebGL-disabled embedded views. Uses the same triangle
// buffers, transforms and animation rig. No second set of mascot artwork.
import {Vector3,Matrix3,Color} from '../vendor/three/three.module.js';
const key=new Vector3(-.55,.75,.65).normalize();
const half=key.clone().add(new Vector3(0,0,1)).normalize();
const srgb=Float32Array.from({length:1025},(_,i)=>new Color(i/1024,0,0).convertLinearToSRGB().r*255);
const channel=x=>srgb[Math.min(1024,Math.max(0,Math.round(x*1024)))];
export function softwareStage(ctx){
  let image,zbuf,size;
  const v=new Vector3(),normal=new Vector3(),matrix=new Matrix3();
  const arrays=new WeakMap();
  function draw(model,width){
    if(size!==width){
      size=width;image=ctx.createImageData(size,size);zbuf=new Float32Array(size*size);
    }
    const rgba=image.data;
    zbuf.fill(-Infinity);rgba.fill(0);
    const f=size*.5/Math.tan(model.camera.fov*Math.PI/360);
    model.scene.updateMatrixWorld(true);
    const clear=[];
    function raster(mesh){
      const g=mesh.geometry,a=g.attributes,p=a.position,n=a.normal,c=a.color,mat=mesh.material;
      let pts=arrays.get(g);
      if(!pts){pts=new Float32Array(p.count*6);arrays.set(g,pts);}
      matrix.getNormalMatrix(mesh.matrixWorld);
      const specular=10+60*(1-(mat.roughness??.8));
      for(let j=0;j<p.count;j++){
        v.fromBufferAttribute(p,j);
        if(a.tip)v.x+=a.tip.getX(j)*model.clock.value*(.8+.2*Math.sin(v.y*.35));
        v.applyMatrix4(mesh.matrixWorld);
        const scale=f/(model.camera.position.z-v.z),t=j*6;
        pts[t]=size*.5+v.x*scale;pts[t+1]=size*.5-v.y*scale;pts[t+2]=v.z;
        let d=.91,b=0;
        if(n&&!mat.isMeshBasicMaterial){
          normal.fromBufferAttribute(n,j).applyMatrix3(matrix).normalize();
          d=.39+.69*Math.max(0,normal.dot(key))+.13*(1-Math.abs(normal.z));
          b=(mat.clearcoat>.8?.65:.13)*Math.pow(Math.max(0,normal.dot(half)),specular);
        }
        pts[t+3]=channel((c?c.getX(j):mat.color.r)*d+b);
        pts[t+4]=channel((c?c.getY(j):mat.color.g)*d+b);
        pts[t+5]=channel((c?c.getZ(j):mat.color.b)*d+b);
      }
      const indices=g.index?.array,end=indices?.length??p.count;
      for(let j=0;j<end;j+=3){
        const i=(indices?indices[j]:j)*6,k=(indices?indices[j+1]:j+1)*6,l=(indices?indices[j+2]:j+2)*6;
        const x=pts[i],y=pts[i+1],u=pts[k]-x,v=pts[k+1]-y,q=pts[l]-x,r=pts[l+1]-y,den=u*r-q*v;
        if(Math.abs(den)<1e-6||(den>0&&(mat.side===0||mat.transparent)))continue;
        const x0=Math.max(0,Math.ceil(Math.min(x,pts[k],pts[l]))),x1=Math.min(size-1,Math.max(x,pts[k],pts[l]));
        const y0=Math.max(0,Math.ceil(Math.min(y,pts[k+1],pts[l+1]))),y1=Math.min(size-1,Math.max(y,pts[k+1],pts[l+1]));
        for(let py=y0;py<=y1;py++)for(let px=x0;px<=x1;px++){
          const a=((px-x)*r-(py-y)*q)/den,b=((py-y)*u-(px-x)*v)/den,h=1-a-b;
          if(a<0||b<0||h<0)continue;
          const z=h*pts[i+2]+a*pts[k+2]+b*pts[l+2],o=py*size+px;
          if(z<=zbuf[o])continue;
          zbuf[o]=z;
          const alpha=mat.opacity,prior=rgba[o*4+3]*(1-alpha)/255;
          for(let ch=0;ch<3;ch++){
            const value=h*pts[i+3+ch]+a*pts[k+3+ch]+b*pts[l+3+ch];
            rgba[o*4+ch]=(value*alpha+prior*rgba[o*4+ch])/(alpha+prior);
          }
          rgba[o*4+3]=255*(alpha+prior);
        }
      }
    }
    model.scene.traverseVisible(o=>{if(o.isMesh){if(o.material.transparent)clear.push(o);else raster(o);}});
    clear.forEach(raster);
    ctx.putImageData(image,0,0);
  }
  return draw;
}
