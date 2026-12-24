// Orthographic relief renderer. The silhouette is inflated into a height field.
// Compute the surface and fibres once, then animate it inside the existing SVG rig.
const cache = new Map();
const N = 280;
export const materials = ['soft3d','fluffy','clay','glass','plush'];
export function relief(shape, markup, finish, color) {
  if (typeof Path2D === 'undefined' || typeof document === 'undefined') return '';
  const key = [shape,finish,color].join('/');
  if (cache.has(key)) return cache.get(key);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = N;
  const ctx = canvas.getContext('2d', {willReadFrequently:true});
  if (!ctx) return '';
  ctx.fillStyle=color;
  ctx.fillRect(0,0,1,1);
  const rgb=ctx.getImageData(0,0,1,1).data;
  ctx.clearRect(0,0,N,N);
  const path = new Path2D(markup.match(/ d="([^"]+)"/)?.[1] || '');
  if (shape==='round') path.arc(70,76,44,0,2*Math.PI);
  if (shape==='tall') path.roundRect(33,28,74,96,37);
  if (shape==='wide') path.roundRect(16,44,108,76,38);
  if (shape==='squircle') path.roundRect(27,33,86,86,30);
  ctx.scale(2,2);
  ctx.fill(path);
  ctx.globalCompositeOperation='destination-out';
  ctx.beginPath(); ctx.arc(100,36,20,0,Math.PI*2); ctx.fill();
  ctx.resetTransform();
  ctx.globalCompositeOperation='source-over';
  const image=ctx.getImageData(0,0,N,N), pixels=image.data;
  // Solve the membrane equation by multiscale averaging, with zero depth at the rim.
  const z=new Float32Array(N*N);
  for (const step of [32,16,8,4,2,1]) {
    const dy=step*N;
    for (let pass=0;pass<5;pass++) {
      for (let i=N;i<z.length-N;i++) {
        if (!pixels[4*i+3]) continue;
        const x=i%N;
        z[i]=((x>=step?z[i-step]:0)+(x+step<N?z[i+step]:0)+(z[i-dy]||0)+(z[i+dy]||0)+step*step)*.25;
      }
    }
  }
  for(let i=0;i<z.length;i++) z[i]=Math.sqrt(z[i])*1.85;
  let seed=931;
  const rand=()=> (seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296;
  const fur=finish==='fluffy', felt=finish==='plush', glass=finish==='glass';
  const fibres=[];
  for(let i=N;i<z.length-N;i++) {
    const offset=i*4;
    if(!pixels[offset+3]) continue;
    const dx=(z[i-1]-z[i+1])*.5,dy=(z[i-N]-z[i+N])*.5;
    const nz=1/Math.sqrt(1+dx*dx+dy*dy), nx=dx*nz,ny=dy*nz;
    const light=Math.max(0,-.46*nx-.62*ny+.63*nz);
    const shine=Math.max(0,-.26*nx-.34*ny+.9*nz)**(glass?65:14);
    const rim=(1-nz)**2;
    const diffuse=.53+.52*light+.12*rim;
    const white=glass ? .09+.75*shine+.57*rim : finish==='clay' ? .08*light+.055*rand() : .13*light+.18*shine+.14*rim;
    for(let k=0;k<3;k++) pixels[offset+k]=rgb[k]*diffuse*(1-white)+255*white;
    if(glass) pixels[offset+3]*=.62+.36*rim;
    if((fur||felt)&&rand()<.35) {
      const x=i%N,y=Math.floor(i/N), length=(fur?13:4)*(.45+.65*rand());
      const a=Math.atan2(ny+.22,nx+.18*Math.sin(y*.15))+(rand()-.5)*1.5;
      fibres.push([z[i],x,y,Math.cos(a)*length,Math.sin(a)*length,offset]);
    }
  }
  ctx.putImageData(image,0,0);
  ctx.lineWidth=fur?1.05:.8;
  // Back fibres first so the foreground covers their roots.
  for(const [,x,y,u,v,o] of fibres.sort((a,b)=>a[0]-b[0])) {
    const jitter=Math.round((rand()-.46)*80);
    ctx.strokeStyle='rgba('+(pixels[o]+jitter)+','+(pixels[o+1]+jitter)+','+(pixels[o+2]+jitter)+',.76)';
    ctx.beginPath(); ctx.moveTo(x,y); ctx.quadraticCurveTo(x+u*.6-v*.18,y+v*.6+u*.18,x+u,y+v); ctx.stroke();
  }
  const url=canvas.toDataURL();
  if(cache.size>=80) cache.delete(cache.keys().next().value);
  cache.set(key,url);
  return url;
}

export function drawnBody(shape, finish) {
  const layer=attrs=>shape.replace('/>', ' '+attrs+'/>');
  switch(finish) {
    case 'retro': return layer('transform="translate(2 4)" fill="var(--m-eye)" stroke="var(--m-eye)" stroke-width="5"')+layer('stroke="var(--m-eye)" stroke-width="3"')+'<path d="M41 91h9m34 0h9" stroke="var(--m-art-11)" stroke-width="4" stroke-linecap="round"/>';
    case 'paper': return layer('transform="translate(2 5)" fill="var(--m-eye)" opacity=".38"')+layer('stroke="var(--m-art-1)" stroke-width="3"')+layer('transform="translate(-2 -3)" fill="none" stroke="var(--m-art-1)" opacity=".5"');
    case 'sketch': return layer('fill-opacity=".35" stroke="var(--m-eye)" stroke-width="2"')+layer('transform="rotate(-3 70 76) translate(1 2)" fill="none" stroke="var(--m-eye)" opacity=".7" stroke-dasharray="28 2 8 1"');
    case 'mono': return layer('fill="var(--m-art-12)" stroke="var(--m-art-13)" stroke-width="2"');
    case 'neon': return layer('stroke="var(--m-body)" stroke-width="10" opacity=".25"')+layer('fill="var(--m-art-14)" stroke="var(--m-body)" stroke-width="5"')+layer('fill="none" stroke="var(--m-art-1)" stroke-width="1"');
    default: return shape;
  }
}
