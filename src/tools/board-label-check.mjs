import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {root} from './paths.mjs';
import {chromiumPath} from './chromium.mjs';

const modules = new Set(['styles.css','session-activity.js','board-replay.mjs','board-scene.mjs','board-web.mjs','board-labels.mjs',
  'board-regions.mjs','board-region-samples.mjs',
  'board-label-layout.mjs','board-ink.mjs','board-tracks.mjs','board-diagram.mjs','board-writing.mjs','board-bodies.mjs',
  'vendor/chord-geometry.mjs','vendor/rough-4.6.6.mjs','vendor/board-writing/medians.json.gz',
  'vendor/board-writing/pen-paths.json']);
const origin = 'http://board-preview.invalid/';
const assets = new Map();
async function respond(request) {
  if (!request.url().startsWith(origin)) return request.abort();
  const name = new URL(request.url()).pathname.slice(1);
  if (!name) return request.respond({contentType:'text/html; charset=utf-8',
    body:'<!doctype html><meta charset=utf-8><link rel=stylesheet href="/styles.css"><script src="/session-activity.js"></script>'});
  const checker = name === 'board-motion-check.mjs';
  if (!checker && !modules.has(name) && !/^vendor\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+\.woff2$/.test(name)) return request.abort();
  if (!assets.has(name)) assets.set(name,fs.readFile(path.join(root,checker?'src/tools':'src/web',name)));
  const body = await assets.get(name);
  return request.respond({body, contentType:name.endsWith('.css')?'text/css':/\.m?js$/.test(name)?'text/javascript':
    name.endsWith('.woff2')?'font/woff2':'application/json',headers:name.endsWith('.gz')?{'Content-Encoding':'gzip'}:{}});
}

// Use the production SVG and fonts before committing. The SQLite write transaction is
// not held while Chromium renders. Each request has its own unauthenticated, offline page.
export async function checkBoardLabels(snapshot) {
  const puppeteer=createRequire(path.join(root,'runtime/mermaid/package.json'))('puppeteer-core');
  const browser=await puppeteer.launch({executablePath:chromiumPath(),headless:true,pipe:true});
  try {
    const page=await browser.newPage();
    await page.setRequestInterception(true);
    page.on('request',r=>respond(r).catch(()=>{if(!r.isInterceptResolutionHandled())return r.abort();}));
    await page.goto(origin);
    return await page.evaluate(async snapshot=>{
      const {BoardScene}=await import('/board-scene.mjs');
      const {Geometry}=await import('/vendor/chord-geometry.mjs');
      const geometry=new Geometry().load(snapshot.document.geometry), stillValues=geometry.evaluate();
      const angles=geometry.nodes.filter(n=>n.type==='angle'||n.type==='equalAngles');
      const motion=snapshot.document.bodies?.length || snapshot.document.guideRims?.length ? await import('/board-motion-check.mjs') : null;
      await import('/board-replay.mjs');
      customElements.define('loom-layout-preview',class extends BoardScene {});
      const sizes=[[350,280],[690,420]], key=[];
      for(const [width,height] of sizes) for(const replay of snapshot.steps?.length ? [false,true] : [false]){
        const host=document.createElement('section'), surface=document.createElementNS('http://www.w3.org/2000/svg','svg');
        surface.classList.add('board-surface'); surface.style.cssText='width:'+width+'px;height:'+height+'px';
        const scene=document.createElement(replay?'loom-board-replay':'loom-layout-preview');
        host.style.width=width+'px';
        host.append(surface,scene);document.body.replaceChildren(host);
        if(replay){
          host.setAttribute('data-replaying','');scene.start(surface,snapshot,()=>{},false,false,()=>null);scene.seek(0);
        }else{
          scene.surface=surface;scene.fitDocument(snapshot.document);scene.renderDocument(snapshot.document);
        }
        await document.fonts.ready;
        const shown=el=>{
          for(let n=el;n&&n!==surface;n=n.parentElement){
            const style=getComputedStyle(n);
            if(style.display==='none'||style.visibility==='hidden'||Number(style.opacity)===0)return false;
          }
          return true;
        };
        const record=(step)=>{
          const where=(step?'第 '+step+' 步':'编辑视图')+'（画板宽 '+width+' 像素）';
          const outline=surface.getBoundingClientRect();
          const points=[...surface.querySelectorAll('.board-point circle:not(.hit):not(.diagram-selection)')]
            .filter(shown).map(el=>({id:el.closest('[data-object]').dataset.object,box:el.getBoundingClientRect()}));
          const values=scene.frameValues??stillValues;
          for(const node of angles){
            const group=surface.querySelector('[data-object="'+node.id+'"]');
            const paths=[...(group?.querySelectorAll('.measure-mark') ?? [])].filter(shown);
            if(!paths.length)continue;
            const reading=group.querySelector('.board-annotation'), pair=node.type==='equalAngles';
            if(pair && (reading || paths.length!==node.count*2 ||
                paths.filter(p=>p.dataset.angleIndex==='0').length!==node.count))
              throw Error(where+'的等角标记必须成对使用同样的弧数，且不附带度数。');
            for(const path of paths){
              const offset=Number(path.dataset.angleIndex)*3;
              const [a,o,b]=node.parents.slice(offset,offset+3).map(id=>values.get(id));
              const arm=(p)=>{const dx=p.x-o.x,dy=p.y-o.y,length=Math.hypot(dx,dy);return [dx/length,dy/length];};
              const [ux,uy]=arm(a),[vx,vy]=arm(b);
              const expected=Math.acos(Math.max(-1,Math.min(1,ux*vx+uy*vy)));
              const [x,y]=scene.screen([o.x,o.y]);
              const start=path.getPointAtLength(0), length=path.getTotalLength();
              const radius=Math.hypot(start.x-x,start.y-y), middle=path.getPointAtLength(length/2);
              // The sum of the unit rays points into the interior angle. Check the
              // actual SVG arc against it, independently of the signed sweep in the model.
              const hx=ux+vx,hy=uy+vy,bisector=Math.hypot(hx,hy);
              const wrongSide=radius>.5 && bisector>1e-6 &&
                Math.hypot(middle.x-x-radius*hx/bisector,middle.y-y+radius*hy/bisector)>.12+radius*.01;
              const degrees=Number(reading?.textContent.match(/([\d.]+)°$/)?.[1]);
              if((!pair && (!Number.isFinite(degrees)||Math.abs(degrees-expected*180/Math.PI)>.00501)) ||
                  Math.abs(length-radius*expected)>.12+radius*.005||wrongSide)
                throw Error(where+'的角标 '+node.id+' 与两条角边确定的内角不符。');
            }
          }
          if(scene.labelKey?.isConnected){
            const labels=[...scene.labelKey.children];
            if(labels.some(el=>!el.textContent.trim()||el.getBoundingClientRect().width<=0))
              throw Error('第 '+step+' 步在 '+width+' 像素宽的图边标注无法显示。');
            const ids=labels.map(el=>el.dataset.labelFor);
            let entry=key.find(r=>r.width===width&&r.step===step);
            if(!entry)key.push(entry={width,step,objects:[]});
            for(const id of ids)if(!entry.objects.includes(id))entry.objects.push(id);
          }
          // The runtime solver reserves actual strokes and padded glyph bounds. Check
          // its observable postcondition independently, after all SVG/effect transforms.
          const labels=[];
          for(const el of surface.querySelectorAll('text[data-label-ax]')){
            if(!el.textContent||!shown(el))continue;
            const b=el.getBoundingClientRect(),id=el.closest('[data-object]').dataset.object;
            if(!b.width||!b.height)continue;
            if(b.left<outline.left-.5||b.top<outline.top-.5||b.right>outline.right+.5||b.bottom>outline.bottom+.5)
              throw Error(where+'的标注 '+id+' 超出图边。');
            const covered=points.find(({box})=>b.right>box.left+.5&&b.left<box.right-.5&&b.bottom>box.top+.5&&b.top<box.bottom-.5);
            if(covered)throw Error(where+'的标注 '+id+' 遮住了点 '+covered.id+'。');
            const clash=labels.find(({box})=>Math.min(b.right,box.right)-Math.max(b.left,box.left)>.5 &&
              Math.min(b.bottom,box.bottom)-Math.max(b.top,box.top)>.5);
            if(clash)throw Error('第 '+step+' 步在 '+width+' 像素宽仍有标注相叠：'+clash.id+'、'+id+'。');
            labels.push({id,box:b});
          }
        };
        const inspect = motion?.bodyInspector(scene,snapshot.document,stillValues);
        if(!replay){scene.layoutLabels();record(0);inspect?.(0,0);continue;}
        for(const [index,step] of snapshot.steps.entries()){
          scene.seek(index);
          const times=new Set([0,scene.drawingDuration,scene.duration]);
          for(const t of Object.values(step.ink?.guideAt??{}))times.add(t);
          for(const track of step.tracks??[]) {
            times.add(track.startMs); times.add((track.startMs+track.endMs)/2); times.add(track.endMs);
          }
          for(const rule of Object.values(step.ink?.rules??{}))if(rule.atMs!==undefined)times.add(rule.atMs);
          for(const action of [...(step.motion??[]),...(step.folds??[])]){
            const a=action.startMs??0,b=action.endMs??scene.transitionDuration;
            times.add(a);times.add((a+b)/2);times.add(b);
          }
          const labelTimes = new Set(times);
          if(inspect) motion.sampleBodyMotion(scene,step,times);
          for(const time of [...times].sort((a,b)=>a-b)){
            scene.elapsed=time;scene.paint();
            if(labelTimes.has(time))record(index+1);
            inspect?.(index+1,time);
          }
        }
      }
      document.body.replaceChildren();
      return {widths:sizes.map(([w])=>w),key};
    },snapshot);
  } finally {await browser.close();}
}
