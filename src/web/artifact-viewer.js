import {factList} from "./metadata-row.js";

const dialog = document.getElementById('artifactViewer');
const title = document.getElementById('artifactTitle');
const subtitle = document.getElementById('artifactMeta');
const body = document.getElementById('artifactBody');
const back = document.getElementById('artifactBack');
let pending, catalogue, fetchApi, returnTo;
const kindNames = {web:'网页',pdf:'PDF',image:'图片',audio:'音频',video:'视频',text:'文本'};

export function createArtifactMedia(item, onError) {
  const media = document.createElement(({image:'img',audio:'audio',video:'video'})[item.kind] || 'iframe');
  if (media.localName === 'iframe') {
    if (item.kind !== 'pdf') media.setAttribute('sandbox','allow-scripts');
    media.title = item.title;
    media.referrerPolicy = 'no-referrer';
  } else if (item.kind === 'image') media.alt = item.title;
  else { media.controls = true; media.preload = 'metadata'; }
  media.addEventListener('error', onError);
  media.src = item.url;
  return media;
}

function status(message) {
  const p = document.createElement('p');
  p.className = 'artifact-status';
  p.setAttribute('role','status');
  p.textContent = message;
  body.replaceChildren(p);
}
function renderList() {
  title.textContent = catalogue.name + '的制品';
  subtitle.textContent = '';
  back.hidden = true;
  const items = document.createElement('ul');
  items.className = 'artifact-list';
  for (const revision of catalogue.artifacts) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const name = document.createElement('strong'), version = document.createElement('span'), meta = document.createElement('span');
    button.type = 'button';
    name.textContent = revision.title;
    version.className = 'artifact-version';
    version.textContent = '第 '+revision.version+' 版';
    meta.className = 'artifact-origin';
    meta.textContent = revision.session+' 于 '+new Date(revision.createdAt).toLocaleDateString()+' 交付';
    button.append(name,version,meta);
    button.addEventListener('click',()=>load({id:revision.id,title:revision.title}));
    item.append(button);
    items.append(item);
  }
  if (!items.childElementCount) { status('这个项目还没有已交付的制品。'); return; }
  body.replaceChildren(items);
}
async function load(target) {
  pending?.abort();
  const request = pending = new AbortController();
  back.hidden = !catalogue || !target.id;
  title.textContent = target.title || '项目制品';
  subtitle.textContent = '';
  status('正在打开…');
  try {
    if (!target.id) {
      const list = await fetchApi('artifacts?project='+encodeURIComponent(target.project),{signal:request.signal});
      if (pending !== request) return;
      catalogue = list;
      renderList();
      return;
    }
    const item = await fetchApi('artifacts/open?id='+encodeURIComponent(target.id),{signal:request.signal});
    if (pending !== request) return;
    title.textContent = item.title;
    subtitle.replaceChildren(factList(['类型',kindNames[item.kind]], ['版本','第 '+item.version+' 版'],
      ['项目',item.project], ['交付会话',item.session]));
    const media = createArtifactMedia(item,()=>{ if (pending===request) status('制品加载失败，请重新打开。'); });
    body.replaceChildren(media);
  } catch (error) {
    if (pending===request) status(error.message || '暂时无法打开制品。');
  }
}
back.addEventListener('click',()=>{
  pending?.abort(); pending = null;
  if (catalogue) { renderList(); body.querySelector('button')?.focus(); }
});
document.getElementById('artifactClose').addEventListener('click',event=>{
  if (event.detail > 0 && returnTo?.closest('.phone-artifacts-panel')) {
    const row = returnTo;
    row.classList.add('pointer-return');
    row.addEventListener('blur',()=>row.classList.remove('pointer-return'),{once:true});
  }
  dialog.close();
});
dialog.addEventListener('close',()=>{
  if (dialog.open) return;
  pending?.abort(); pending=null; catalogue=null;
  body.replaceChildren();
  if (returnTo?.isConnected) returnTo.focus({preventScroll:true});
  returnTo=null;
});
export function showArtifact(api,target,trigger) {
  fetchApi=api; catalogue=null;
  returnTo=trigger || document.activeElement;
  if (!dialog.open) dialog.showModal();
  load(target);
}
