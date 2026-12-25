// The connection orb, as approved on Dec 18: one colour, a shell of points held together by springs (a tap sends a wave round it),
// real momentum when you flick it, haptics, and pinch or double-tap to go inside. Your confirmed connections sit on its surface.
// It replaces only how Your network is drawn (O.myOrb); the written list under it and every action stay as they were.
(function (O) {
  'use strict';
  if (!O) return;
  var orbFallback = O.myOrb;
  function people(conns, mode) {
    var list = (conns || []).filter(function (c) { return c.status === 'confirmed' && c.other; });
    if (mode === 'new') { var cut = Date.now() - 30 * 864e5; list = list.filter(function (c) { return c.confirmedAt && new Date(c.confirmedAt).getTime() >= cut; }); }
    if (mode === 'history') list = list.slice().sort(function (a, b) { return String(a.confirmedAt || '').localeCompare(String(b.confirmedAt || '')); });
    return list.slice(0, 60).map(function (c) { return { n: c.other.displayName || c.other.username || 'Someone', id: c.id, line: c.confirmedAt ? 'connected ' + O.when(c.confirmedAt) : '' }; });
  }
  var last = null;
  O.orb3d = true;
  // Drawn as in the approved preview: a dark stage with the title, one line under it, the orb filling the space, and pill buttons below.
  // It shows even before anyone is connected (an empty shell around you), so the old orb never comes back.
  O.myOrb = function (connections, mode, extra) {
    if (!connections) return '';
    var ps = people(connections, mode); last = ps;
    var waiting = connections.filter(function (c) { return c.status === 'pending' && c.awaiting === 'you'; }).length;
    var line = ps.length ? (ps.length === 1 ? '1 person' : ps.length + ' people') + '. Drag to spin it, pinch to go inside.'
      : mode === 'new' ? 'No new connections in the last 30 days.'
      : waiting ? (waiting === 1 ? '1 person is' : waiting + ' people are') + ' waiting for your answer.' : 'People who confirm you will appear here.';
    return '<section class="orb-hero orb3d-wrap" aria-label="Your connection orb"><h2 class="orb3d-title">Your connections</h2><p class="orb3d-sub" aria-live="polite">' + O.esc(line) + '</p>' +
      '<canvas class="orb3d" role="img" aria-label="' + O.esc((ps.length ? line.split('.')[0] + ' you are connected to,' : 'Your connections,') + ' on a sphere around you') + '"></canvas>' + (extra || '') +
      (ps.length || waiting ? '' : '<div class="orb3d-acts"><button type="button" class="orb3d-pill" data-do="tab" data-k="search">Find people</button></div>') + '</section>';
  };
  /** The same stage before anything is known: the orb turns, and says that it is connecting. */
  O.orbWaiting = function () { last = []; return '<section class="orb-hero orb3d-wrap" aria-label="Your connection orb"><h2 class="orb3d-title">Your connections</h2><p class="orb3d-sub" aria-live="polite">Connecting to Olora…</p><canvas class="orb3d" role="img" aria-label="Your connections, on a sphere around you"></canvas></section>'; };
  O.afterRender.push(function (root) {
    var cv = (root || document).querySelector('canvas.orb3d'); if (!cv || cv._on || !last) return; cv._on = true;
    mount(cv, cv.parentNode.querySelector('.orb3d-sub'), last);
  });
  function mount(cv, sub, data) {

/* Olora orb: one colour, a sphere of points held together by springs, real momentum, and haptics. */
const ctx=cv.getContext('2d');
const calm=matchMedia('(prefers-reduced-motion: reduce)');
const TAU=Math.PI*2, GOLD=2.399963229, INK='206,214,255';
let W=0,H=0,dpr=1,R=100,cx=0,cy=0;
function size(){ dpr=Math.min(devicePixelRatio||1,2.5); W=cv.clientWidth; H=cv.clientHeight; cv.width=W*dpr; cv.height=H*dpr; ctx.setTransform(dpr,0,0,dpr,0,0); R=Math.min(W,H)*.36; cx=W/2; cy=H/2; }
new ResizeObserver(size).observe(cv); size();

/* haptics: in the app these go through Olora's haptics; here the browser's vibration, where allowed */
let lastBuzz=0;
function buzz(p){ const n=performance.now(); if(n-lastBuzz<35) return; lastBuzz=n; try{ if(window.Capacitor&&Capacitor.Plugins&&Capacitor.Plugins.Haptics) Capacitor.Plugins.Haptics.impact({style:p>12?'MEDIUM':'LIGHT'}); else if(navigator.vibrate) navigator.vibrate(p); }catch(_){} }

/* the shell: points evenly over a sphere; each sits on a spring and is tied to its neighbours, so a push travels as a wave */
const N=520, pts=[];
for(let i=0;i<N;i++){ const y=1-(i+.5)/N*2, r=Math.sqrt(1-y*y), a=i*GOLD; pts.push({x:Math.cos(a)*r,y,z:Math.sin(a)*r,u:0,v:0,nb:[],tw:Math.random()*TAU}); }
const links=[];
pts.forEach((p,i)=>{ pts.map((q,j)=>[j,(p.x-q.x)**2+(p.y-q.y)**2+(p.z-q.z)**2]).filter(v=>v[0]!==i).sort((a,b)=>a[1]-b[1]).slice(0,4).forEach(v=>{ p.nb.push(v[0]); if(v[0]>i&&v[1]<.06) links.push([i,v[0]]); }); });
const K=38, C=26, DAMP=3.2; // spring back, neighbour coupling, damping

const PEOPLE=data.map(p=>p.n); const firstLine=sub.textContent; const restLine=()=>people.length?(people.length===1?'1 person':people.length+' people')+'. Drag to spin it, tap someone.':firstLine;
function place(i,n,off){ const y=1-(i+.5)/n*2, r=Math.sqrt(1-y*y), a=i*GOLD+off; return [Math.cos(a)*r,y,Math.sin(a)*r]; }
const people=data.map((d,i)=>{ const [x,y,z]=place(i,data.length,.4); return {n:d.n,id:d.id,line:d.line,x,y,z,s:1,sv:0,front:0}; });

/* rotation with momentum: angular velocity, friction, a gentle pull back to a resting tilt */
let rx=-.28, ry=0, wx=0, wy=.18, mode='rest', focus=-1, aim=null, energy=0;
const FRICTION=1.5, IDLE={rest:.16,search:1.1,intro:.3};
function rot(x,y,z){ const c=Math.cos(ry), s=Math.sin(ry), c2=Math.cos(rx), s2=Math.sin(rx); const x1=x*c+z*s, z1=-x*s+z*c; return [x1, y*c2-z1*s2, y*s2+z1*c2]; }
function unrot(x,y,z){ const c2=Math.cos(-rx), s2=Math.sin(-rx); const y1=y*c2-z*s2, z1=y*s2+z*c2; const c=Math.cos(-ry), s=Math.sin(-ry); return [x*c+z1*s, y1, -x*s+z1*c]; }
/* the camera: pinch or scroll to move it, even through the shell to look from inside */
let CZ=3.4, czT=3.4, wasInside=false;
function proj(x,y,z,rad){ const d=CZ-z, f=d>.06?3.4/d:-1; return [cx+x*rad*f, cy-y*rad*f, f]; }
const near=f=>f<0?0:Math.min(1,Math.max(0,(f-.77)/.65))*(f>5?Math.max(0,1-(f-5)/6):1);
/* fine detail: two thin orbits and a little dust inside */
const rings=[[.42,.2],[-.35,1.25]].map(([tilt,turn])=>Array.from({length:140},(_,k)=>{ const a=k/140*TAU, x=Math.cos(a)*1.16, z=Math.sin(a)*1.16, y1=-z*Math.sin(tilt), z1=z*Math.cos(tilt); return [x*Math.cos(turn)+z1*Math.sin(turn), y1, -x*Math.sin(turn)+z1*Math.cos(turn)]; }));
const dust=Array.from({length:90},()=>{ const u=Math.random()*2-1, a=Math.random()*TAU, r=.25+Math.random()*.65, s=Math.sqrt(1-u*u); return [Math.cos(a)*s*r,u*r,Math.sin(a)*s*r,Math.random()*TAU]; });

let drag=null, pinch=null, lastTap=0; const ptrs=new Map();
cv.addEventListener('pointerdown',e=>{ cv.setPointerCapture(e.pointerId); ptrs.set(e.pointerId,[e.offsetX,e.offsetY]);
  if(ptrs.size===2){ const [p,q]=[...ptrs.values()]; pinch={d:Math.hypot(p[0]-q[0],p[1]-q[1]),cz:czT}; drag=null; return; }
  drag={lx:e.offsetX,ly:e.offsetY,t:performance.now(),moved:0,hist:[]}; aim=null; wx*=.3; wy*=.3; buzz(4); cv.style.cursor='grabbing'; });
cv.addEventListener('pointermove',e=>{ if(!ptrs.has(e.pointerId)) return; ptrs.set(e.pointerId,[e.offsetX,e.offsetY]);
  if(pinch&&ptrs.size===2){ const [p,q]=[...ptrs.values()]; czT=Math.max(.15,Math.min(5,pinch.cz*Math.pow(pinch.d/Math.max(Math.hypot(p[0]-q[0],p[1]-q[1]),1),1.3))); return; }
  if(!drag) return; const now=performance.now(), dx=e.offsetX-drag.lx, dy=e.offsetY-drag.ly; drag.moved+=Math.abs(dx)+Math.abs(dy);
  const sens=.95*Math.min(1,CZ/3.4+.25); ry+=dx/R*sens; rx=Math.max(-1.3,Math.min(1.3,rx+dy/R*sens)); drag.hist.push([now,dx/R*sens,dy/R*sens]); while(drag.hist.length&&now-drag.hist[0][0]>90) drag.hist.shift(); drag.lx=e.offsetX; drag.ly=e.offsetY; });
cv.addEventListener('pointerup',e=>{ ptrs.delete(e.pointerId); cv.style.cursor='grab'; if(pinch){ if(ptrs.size<2) pinch=null; return; } if(!drag) return;
  const h=drag.hist, span=h.length>1?(h[h.length-1][0]-h[0][0])/1000:0; if(span>.008&&performance.now()-h[h.length-1][0]<60){ wy=h.reduce((s,v)=>s+v[1],0)/span; wx=h.reduce((s,v)=>s+v[2],0)/span; wy=Math.max(-9,Math.min(9,wy)); wx=Math.max(-6,Math.min(6,wx)); }
  if(drag.moved<8){ const n=performance.now(); if(n-lastTap<320){ czT=CZ<1.2?3.4:.32; buzz(10); lastTap=0; } else { lastTap=n; tap(e.offsetX,e.offsetY); } } drag=null; });
cv.addEventListener('pointercancel',e=>{ ptrs.delete(e.pointerId); pinch=null; drag=null; });
cv.addEventListener('wheel',e=>{ e.preventDefault(); czT=Math.max(.15,Math.min(5,czT*Math.exp(e.deltaY*.0015))); },{passive:false});

function tap(x,y){
  let best=-1,bd=1e9; people.forEach((p,i)=>{ if(p.sx==null||p.depth<-.1) return; const d=Math.hypot(p.sx-x,p.sy-y); if(d<bd&&d<36){bd=d;best=i;} });
  if(best>=0){ focus=best; const p=people[best]; let a=Math.atan2(-p.x,p.z); a=ry+((a-ry+Math.PI)%TAU+TAU)%TAU-Math.PI; aim={ry:a,rx:Math.asin(Math.max(-1,Math.min(1,p.y)))*.85}; wx=wy=0; p.sv+=4;
    sub.textContent=p.n+(p.line?' · '+p.line:''); buzz(14); energy=Math.min(energy+.5,1.2); return; }
  const nx=(x-cx)/R, ny=-(y-cy)/R, d2=nx*nx+ny*ny; if(d2>1.3) return;
  const [px,py,pz]=unrot(nx,ny,Math.sqrt(Math.max(0,1-d2)));
  pts.forEach(p=>{ const c=p.x*px+p.y*py+p.z*pz; if(c>.82) p.v-=5.5*(c-.82)/.18; }); // a push inward where the finger landed; the springs carry it round
  focus=-1; sub.textContent=restLine(); buzz(10); setTimeout(()=>buzz(6),90); energy=Math.min(energy+.4,1.2);
}

const pulses=[];
const iv=setInterval(()=>{ if(!document.body.contains(cv)){ clearInterval(iv); return; } if(!document.hidden&&!calm.matches&&people.length) pulses.push({i:Math.floor(Math.random()*people.length),t:performance.now(),d:mode==='search'?600:1100}); }, mode==='search'?700:1500);

let last=performance.now(), lastFront=-1, t=0;
function frame(now){ if(!document.body.contains(cv)) return;
  const dt=Math.min((now-last)/1000,.033); last=now; if(!calm.matches) t+=dt;
  if(!W){ requestAnimationFrame(frame); return; }
  const prevRy=ry, prevRx=rx;
  if(!drag){
    if(aim){ const k=1-Math.exp(-dt*7); ry+=(aim.ry-ry)*k; rx+=(aim.rx-rx)*k; if(Math.abs(aim.ry-ry)<.001&&Math.abs(aim.rx-rx)<.001) aim=null; }
    else { const f=Math.exp(-dt*FRICTION); const idle=IDLE[mode]; wy=idle+(wy-idle)*f; wx*=f; wx+=(-.28-rx)*dt*2.2; ry+=wy*dt; rx=Math.max(-1.3,Math.min(1.3,rx+wx*dt)); }
  }
  const spin=Math.hypot((ry-prevRy)/dt,(rx-prevRx)/dt)||0;
  energy*=Math.exp(-dt*1.4);
  CZ+=(czT-CZ)*(1-Math.exp(-dt*6));
  const inside=CZ<1.02; if(inside!==wasInside){ wasInside=inside; buzz(16); sub.textContent=inside?'Inside your circle. Drag to look around.':restLine(); }
  const f0=Math.min(3.4/Math.max(CZ,.06),4);
  // physics: each point is a mass on a spring, pulled by its neighbours; spinning fast swells the equator a little
  const sub2=3, h=dt/sub2;
  for(let s=0;s<sub2;s++){
    for(const p of pts){ let lap=0; for(const j of p.nb) lap+=pts[j].u-p.u; const [,yy]=rot(p.x,p.y,p.z); const swell=Math.min(spin*spin*.0012,.05)*(1-yy*yy);
      const a=-K*(p.u-swell)+C*lap-DAMP*p.v; p.v+=a*h; }
    for(const p of pts) p.u+=p.v*h;
  }
  for(const p of people){ p.sv+=(-60*(p.s-1)-9*p.sv)*dt; p.s+=p.sv*dt; }
  // a light tick each time someone passes the front while it turns, like a dial
  let fr=-1,fz=.9; people.forEach((p,i)=>{ const [,,z]=rot(p.x,p.y,p.z); if(z>fz){fz=z;fr=i;} }); if(fr!==lastFront&&fr>=0&&spin>.4&&!aim) buzz(3); lastFront=fr;

  ctx.clearRect(0,0,W,H);
  const e=energy+(mode==='search'?.35:0), breathe=1+Math.sin(t*1.05)*.01, rad=R*breathe;
  let g=ctx.createRadialGradient(cx,cy,rad*.2*f0,cx,cy,rad*1.75*f0);
  g.addColorStop(0,`rgba(${INK},${.10+e*.06})`); g.addColorStop(1,`rgba(${INK},0)`);
  ctx.fillStyle=g; ctx.beginPath(); ctx.arc(cx,cy,rad*1.75*f0,0,TAU); ctx.fill();

  const P=pts.map(p=>{ const k=1+p.u*.35+Math.sin(t*.9+p.tw)*.004; const [x,y,z]=rot(p.x*k,p.y*k,p.z*k); const [sx,sy,f]=proj(x,y,z,rad); return {sx,sy,z,f,u:p.u}; });
  ctx.globalCompositeOperation='lighter';
  ctx.lineWidth=.6;
  for(const [a,b] of links){ const p=P[a], q=P[b]; if(p.f<0||q.f<0) continue; const nf=near((p.f+q.f)/2), al=(.025+.17*nf**2.2)*(1+e*.5);
    ctx.strokeStyle=`rgba(${INK},${al.toFixed(3)})`; ctx.beginPath(); ctx.moveTo(p.sx,p.sy); ctx.lineTo(q.sx,q.sy); ctx.stroke(); }
  for(let i=0;i<N;i++){ const p=P[i]; if(p.f<0) continue; const fr2=near(p.f), r=Math.min((.45+1.25*fr2)*p.f*(1+Math.abs(p.u)*3),5), al=(.08+.8*fr2*fr2)*(1+Math.abs(p.u)*4);
    ctx.fillStyle=`rgba(${INK},${Math.min(al,1).toFixed(3)})`; ctx.beginPath(); ctx.arc(p.sx,p.sy,r,0,TAU); ctx.fill(); }
  ctx.lineWidth=.6;
  for(const ring of rings){ let prev=null; for(const q of ring){ const [x,y,z]=rot(q[0],q[1],q[2]), [sx,sy,f]=proj(x,y,z,rad); if(prev&&f>0&&prev[2]>0){ ctx.strokeStyle=`rgba(${INK},${(.03+.12*near((f+prev[2])/2)).toFixed(3)})`; ctx.beginPath(); ctx.moveTo(prev[0],prev[1]); ctx.lineTo(sx,sy); ctx.stroke(); } prev=[sx,sy,f]; } }
  for(const d of dust){ const [x,y,z]=rot(d[0],d[1],d[2]), [sx,sy,f]=proj(x,y,z,rad); if(f<0) continue; const al=(.05+.35*near(f))*(.6+.4*Math.sin(t*1.7+d[3]))*(CZ<1.6?1.6:1); ctx.fillStyle=`rgba(${INK},${Math.min(al,.9).toFixed(3)})`; ctx.beginPath(); ctx.arc(sx,sy,Math.min(.6*f,3),0,TAU); ctx.fill(); }
  const pc=(1+.06*Math.sin(t*2)+e*.12)*f0;
  g=ctx.createRadialGradient(cx,cy,0,cx,cy,rad*.4*pc); g.addColorStop(0,'rgba(255,255,255,.9)'); g.addColorStop(.22,`rgba(${INK},.5)`); g.addColorStop(1,`rgba(${INK},0)`);
  ctx.fillStyle=g; ctx.beginPath(); ctx.arc(cx,cy,rad*.4*pc,0,TAU); ctx.fill();

  const order=people.map((p,i)=>{ const [x,y,z]=rot(p.x*p.s,p.y*p.s,p.z*p.s); const [sx,sy,f]=proj(x,y,z,rad); p.sx=f>0?sx:null; p.sy=sy; p.depth=f>0?z:-9; return {i,sx,sy,z,f}; }).filter(o=>o.f>0).sort((a,b)=>a.z-b.z);
  for(const o of order){ const fr2=near(o.f), on=o.i===focus, mx=(cx+o.sx)/2+(o.sy-cy)*.1, my=(cy+o.sy)/2-(o.sx-cx)*.1;
    ctx.strokeStyle=`rgba(${INK},${on?.55:.04+.16*fr2})`; ctx.lineWidth=on?1.4:.8; ctx.beginPath(); ctx.moveTo(cx,cy); ctx.quadraticCurveTo(mx,my,o.sx,o.sy); ctx.stroke(); }
  for(let k=pulses.length-1;k>=0;k--){ const pu=pulses[k], a=(now-pu.t)/pu.d; if(a>1){pulses.splice(k,1);continue;} const o=people[pu.i]; if(o.sx==null) continue;
    const mx=(cx+o.sx)/2+(o.sy-cy)*.1, my=(cy+o.sy)/2-(o.sx-cx)*.1;
    for(let j=0;j<6;j++){ const tt=Math.max(0,a-j*.03), e2=tt<.5?2*tt*tt:1-(-2*tt+2)**2/2, x=(1-e2)**2*cx+2*(1-e2)*e2*mx+e2*e2*o.sx, y=(1-e2)**2*cy+2*(1-e2)*e2*my+e2*e2*o.sy;
      ctx.fillStyle=`rgba(255,255,255,${(.8-j*.13)*(o.depth>0?1:.4)})`; ctx.beginPath(); ctx.arc(x,y,2.6-j*.35,0,TAU); ctx.fill(); } }
  ctx.globalCompositeOperation='source-over';
  for(const o of order){ const p=people[o.i], fr2=near(o.f), on=o.i===focus, r=Math.min((on?16:9+6*fr2)*o.f,46);
    g=ctx.createRadialGradient(o.sx,o.sy,r*.5,o.sx,o.sy,r*2.6); g.addColorStop(0,`rgba(${INK},${(.12+.25*fr2)*(on?1.8:1)})`); g.addColorStop(1,`rgba(${INK},0)`); ctx.fillStyle=g; ctx.beginPath(); ctx.arc(o.sx,o.sy,r*2.6,0,TAU); ctx.fill();
    ctx.fillStyle=`rgba(236,239,255,${.25+.75*fr2})`; ctx.beginPath(); ctx.arc(o.sx,o.sy,r,0,TAU); ctx.fill();
    if(on){ ctx.strokeStyle='rgba(255,255,255,.9)'; ctx.lineWidth=1.5; ctx.beginPath(); ctx.arc(o.sx,o.sy,r+4,0,TAU); ctx.stroke(); }
    if(fr2>.5||on){ ctx.fillStyle=`rgba(14,15,34,${Math.min(1,(fr2-.45)*3)+(on?1:0)})`; ctx.font=`600 ${Math.round(r*.95)}px Inter,sans-serif`; ctx.textAlign='center'; ctx.textBaseline='middle'; ctx.fillText(p.n[0],o.sx,o.sy+.5); }
    if(on||fr2>.85){ ctx.fillStyle=`rgba(238,240,255,${on?1:(fr2-.85)*6.6})`; ctx.font=`${on?600:500} ${on?15:13}px Inter,sans-serif`; ctx.textAlign='center'; ctx.textBaseline='alphabetic'; ctx.fillText(p.n,o.sx,o.sy+r+17); } }
  if(CZ>1.15){ g=ctx.createRadialGradient(cx,cy,rad*.9*f0,cx,cy,rad*1.06*f0); g.addColorStop(0,`rgba(${INK},0)`); g.addColorStop(.75,`rgba(${INK},${.07+e*.05})`); g.addColorStop(1,`rgba(${INK},0)`);
  ctx.fillStyle=g; ctx.beginPath(); ctx.arc(cx,cy,rad*1.06*f0,0,TAU); ctx.fill(); }
  if(!calm.matches||drag||aim||Math.abs(czT-CZ)>.002) requestAnimationFrame(frame);
}
calm.addEventListener('change',()=>requestAnimationFrame(frame));
cv.addEventListener('pointerdown',()=>{ if(calm.matches) requestAnimationFrame(frame); });
requestAnimationFrame(frame);

  }
}(window.Olora));
