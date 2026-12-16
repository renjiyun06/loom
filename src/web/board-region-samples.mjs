// These snippets run in the region, never in the editor. Edits travel with the drawing.
function orbit() {
  const {x, y, radius: r} = loomRegion.safe;
  const W = innerWidth, H = innerHeight;
  const canvas = document.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  canvas.width = W * 2;
  canvas.height = H * 2;
  ctx.scale(2, 2);
  const box = new THREE.BoxGeometry(2.34, 2.34, 2.34);
  const vertex = (attr, i) => new THREE.Vector3().fromBufferAttribute(box.attributes[attr], i);
  const faces = ['#687bf1','#687bf1','#99f4e2','#507abb','#29bcb8','#29bcb8'].map((color,i) => ({
    color, normal: vertex('normal', 4*i), points: [0,1,3,2].map(k => vertex('position',4*i+k)),
  }));
  const tau = 2 * Math.PI;
  const {sin,cos} = Math;
  function dot(x,y,r,color) {
    ctx.beginPath();
    ctx.arc(x,y,r,0,tau);
    ctx.fillStyle = color;
    ctx.fill();
  }
  function star(x,y,s,color) {
    ctx.beginPath();
    for(let i=0;i<8;i++) {
      const d=i%2 ? .33*s : s;
      ctx.lineTo(x+.82*d*cos(i*tau/8),y+d*sin(i*tau/8));
    }
    ctx.fillStyle=color;
    ctx.fill();
  }
  const path = a => [2.73*cos(a)+.325*sin(a),.887*cos(a)-sin(a)-.07];
  function arc(a,color) {
    ctx.beginPath();
    for(let i=0;i<=90;i++) ctx.lineTo(...path(a+i*Math.PI/90));
    ctx.strokeStyle=color;
    ctx.lineWidth=.032;
    ctx.stroke();
  }
  function sun(a) {
    const [px,py]=path(a);
    for(let i=1;i<4;i++) dot(...path(a-.15-.083*i),.06-i*.012,'#ffca71');
    const glow=ctx.createRadialGradient(px-.09,py+.11,.015,px,py,.32);
    glow.addColorStop(0,'#ffeba4');
    glow.addColorStop(.65,'#ffbb54');
    glow.addColorStop(1,'#f19438');
    dot(px,py,.30,glow);
    dot(px-.09,py+.1,.074,'#fffbe6');
  }
  function draw(t) {
    ctx.fillStyle='#10203c';
    ctx.fillRect(0,0,W,H);
    ctx.save();
    ctx.translate(x,y);
    ctx.scale(r/3.23,-r/3.23);
    ctx.lineJoin='round';
    ctx.lineCap='round';
    star(-1.97,1.7,.19,'#ffe3a7');
    star(1.18,2.12,.12,'#56c2cd');
    star(1.82,-1.74,.14,'#a6caf7');
    dot(-1.1,-2.29,.076,'#577cc0');
    const a=(.755+2*t)%tau;
    arc(Math.PI,'#47749b');
    if(a>=Math.PI) sun(a);
    const angle = new THREE.Euler(.49+.11*sin(t),t-Math.PI/4,.044*sin(t*2)+.024*(cos(t)-1));
    for(const face of faces) {
      const n=face.normal.clone().applyEuler(angle);
      if(n.z<=0) continue;
      ctx.beginPath();
      for(const pt of face.points) {
        const p=pt.clone().applyEuler(angle);
        ctx.lineTo(p.x,p.y+.105*sin(t));
      }
      ctx.closePath();
      ctx.fillStyle=face.color;
      ctx.fill();
      ctx.lineWidth=n.y>.45 ? .023 : .014;
      ctx.strokeStyle=n.y>.45 ? '#e0fff6' : '#b0e1eb';
      ctx.stroke();
    }
    arc(0,'#ffbf68');
    if(a<Math.PI) sun(a);
    ctx.restore();
  }
  let elapsed=0, last=performance.now(), playing=true, pending;
  function frame(now) {
    if (!playing) return;
    elapsed=(elapsed+Math.min(now-last,80))%6000;
    last=now;
    draw(elapsed*tau/6000);
    pending=requestAnimationFrame(frame);
  }
  function toggle() {
    playing=!playing;
    if (playing) frame(last=performance.now());
    else cancelAnimationFrame(pending);
  }
  canvas.onclick=toggle;
  onkeydown=e=>{ if(e.code==='Space'&&!e.repeat) {e.preventDefault();toggle();} };
  frame(last);
}

function stars() {
  const {x,y,radius:r}=loomRegion.safe;
  const canvas=document.querySelector('canvas'), ctx=canvas.getContext('2d');
  const w=innerWidth, h=innerHeight;
  canvas.width=w*2;
  canvas.height=h*2;
  ctx.scale(2,2);
  ctx.textAlign='center';
  ctx.textBaseline='middle';
  let score=0, start=0, px=x, py=y, held=0;
  function label(s,dy,size,ink) {
    ctx.fillStyle=ink;
    ctx.font='bold '+size*r+'px system-ui';
    ctx.fillText(s,x,y+dy*r);
  }
  function tick(now) {
    const sec=(now-start)/1000;
    ctx.fillStyle='#143841';
    ctx.fillRect(0,0,w,h);
    const done=score===8;
    label(done ? '全部点亮！' : '点星星   '+score+' / 8',-.76,.155,'#aff4da');
    label(done ? (held/1000).toFixed(1)+' 秒 · 再来一局' : !score ? '点亮 8 颗星' : sec.toFixed(1)+' 秒',.76,.12,'#fff4d4');
    ctx.save();
    ctx.translate(px,py);
    ctx.rotate(Math.sin(now/430)*.2);
    ctx.beginPath();
    for(let i=0;i<10;i++) {
      const a=i*Math.PI/5, d=r*(i%2 ? .102 : .215)*(1+.06*Math.sin(now/190));
      ctx.lineTo(Math.sin(a)*d,-Math.cos(a)*d);
    }
    ctx.closePath();
    ctx.fillStyle='#ffcc6c';
    ctx.fill();
    ctx.restore();
    requestAnimationFrame(tick);
  }
  canvas.onpointerdown=e=>{
    if(Math.hypot(e.clientX-px,e.clientY-py)>.255*r) return;
    if(score===8) score=0;
    else {
      if(!score) start=performance.now();
      score++;
    }
    canvas.setAttribute('aria-label','已点亮 '+score+' 颗星');
    if(!score) return;
    if(score===8) {held=performance.now()-start;px=x;py=y;return;}
    const a=score*2.4+start*.01;
    px=x+.59*r*Math.cos(a);
    py=y+.404*r*Math.sin(a);
  };
  requestAnimationFrame(tick);
}

// A declarative region in the existing portable HTML format. Older editors
// show a reload hint. The native control never interprets the data as markup.
const dialogStart='<loom-board-dialog>刷新页面后，双击这里开始对话。<script type="application/json">';
const skyStart='<loom-board-dialog data-skin="sky" style="display:grid;place-content:center;text-align:center;height:100%;background:#12213d;color:#ffdd93;font:bold calc(16 * var(--loom-paper-px)) / 2 system-ui">✦ 云海电台 ✦<br>刷新页面后双击接通<script type="application/json">';
const dialogEnd='</script></loom-board-dialog>';

export function dialogSkin(region) {
  return region?.html?.startsWith(skyStart) ? 'sky' : '';
}

export function dialogHTML(turns,skin='') {
  return (skin==='sky'?skyStart:dialogStart)+JSON.stringify(turns).replaceAll('<','\\u003c')+dialogEnd;
}

export function dialogTurns(region) {
  const html=region?.html;
  const skin=dialogSkin(region),start=skin?skyStart:dialogStart;
  if (!html || region.three || !html.startsWith(start) || !html.endsWith(dialogEnd)) return null;
  try {
    const rows=JSON.parse(html.slice(start.length,-dialogEnd.length));
    if (Array.isArray(rows) && rows.length<=32 && rows.every(pair=>Array.isArray(pair) &&
        pair.length===2 && pair.every(s=>typeof s==='string')) && html===dialogHTML(rows,skin)) return rows;
  } catch { /* Ordinary HTML stays in the sandbox. */ }
  return null;
}

const stationHTML='<loom-board-activity>星港信号站 · 刷新画板后查看会话活动</loom-board-activity>';
export function isStation(region) {
  return region?.html===stationHTML && !region.three;
}

const engineHTML='<loom-board-load>云海动力舱 · 刷新画板后查看整机负载</loom-board-load>';
export function isEngine(region) {
  return region?.html===engineHTML && !region.three;
}

export const regionSamples = [
  {title:'旋转方块', three:true, html:'<canvas style="width:100%;height:100%"></canvas>\n<script>('+orbit.toString()+')()</script>'},
  {title:'点星星', html:'<canvas style="width:100%;height:100%"></canvas>\n<script>('+stars.toString()+')()</script>'},
  {title:'画板对话', html:dialogHTML([])},
  {title:'云海电台', html:dialogHTML([],'sky')},
  {title:'星港信号站', html:stationHTML},
  {title:'云海动力舱', html:engineHTML},
];
