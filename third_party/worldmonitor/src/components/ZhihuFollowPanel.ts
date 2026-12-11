import { Panel } from './Panel';
import { fetchLocal } from '@/bootstrap/loom-layout';
import { t } from '@/services/i18n';
import { h } from '@/utils/dom-utils';
import './zhihu-follow.css';

type Story = { url:string; title:string; kind:string; excerpt:string; count:number };
type Activity = { actor:string; action:string; observed:number; actionAt:number | null; when:string; author:string; published:string } & Omit<Story, 'count'>;
type Snapshot = {
  state:string; collecting:boolean; lastSuccess:number | null; lastGap:number | null;
  briefState:string | null;
  activity:Activity[]; originals:Story[]; brief:{at:number; items:{url:string; title:string; note:string}[]} | null;
};
const endpoint = '/api/loom-zhihu-follow';
const date = (value:number) => new Date(value).toLocaleString('zh-CN', {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
function original(url:string, title:string) {
  return /^https:\/\/(?:www\.zhihu\.com\/(?:question\/\d+(?:\/answer\/\d+)?|pin\/\d+)|zhuanlan\.zhihu\.com\/p\/\d+)$/.test(url)
    ? h('a', {href:url, target:'_blank', rel:'noopener noreferrer', referrerpolicy:'no-referrer'}, title) : h('span', title);
}

export class ZhihuFollowPanel extends Panel {
  private current?: Snapshot;
  private tab: 'feed' | 'brief' = 'feed';
  private busy = false;
  private error = '';

  constructor() {
    super({id:'zhihu-follow', title:t('panels.zhihu-follow'), showCount:true});
    this.runWhenConnected(() => {
      void this.load();
      const timer = window.setInterval(() => { if (!document.hidden) void this.load(); }, 15_000);
      this.signal.addEventListener('abort', () => clearInterval(timer), {once:true});
    });
  }

  private async load(action?: 'refresh' | 'login') {
    if (this.busy || this.signal.aborted) return;
    this.busy = true;
    try {
      const response = await fetchLocal(endpoint + (action ? '/' + action : ''), {
        method:action ? 'POST' : 'GET', headers:{'X-Loom-Follow':'1'}, cache:'no-store', redirect:'error',
        signal:AbortSignal.any([this.signal, AbortSignal.timeout(25_000)]),
      });
      if (!response.ok) throw Error();
      const data = await response.json() as Snapshot;
      if (JSON.stringify(this.current) !== JSON.stringify(data) || this.error) {
        this.current = data;
        this.error = '';
        this.render();
      }
    } catch {
      if (!this.signal.aborted) { this.error = '暂时连不上本机采集服务'; this.render(); }
    } finally { this.busy = false; }
  }

  private render() {
    const data = this.current;
    const controls = h('div', {className:'zf-controls'});
    for (const [key,label] of [['feed','关注动态'],['brief','个人简报']] as const) {
      controls.append(h('button', {type:'button', 'aria-pressed':String(this.tab === key),
        onclick:() => { this.tab = key; this.render(); }}, label));
    }
    controls.append(h('button', {type:'button', className:'zf-refresh', disabled:data?.collecting,
      onclick:() => void this.load('refresh')}, data?.collecting ? '采集中…' : '刷新'));
    const body = h('div', {className:'zhihu-follow-body'}, controls);
    const status = this.error || (data?.state === 'login' ? '知乎需要登录或验证，采集已暂停。' :
      data?.state === 'unavailable' ? '这次未能读取关注页，将自动重试。' : '');
    if (status) body.append(h('p', {className:'zf-status',role:'status'}, status));
    if (data?.state === 'login') body.append(h('button', {type:'button', onclick:() => void this.load('login')}, '打开知乎登录'), ' 完成后点「刷新」');
    if (data?.lastSuccess) body.append(h('p', {className:'zf-meta'}, '最近采集 ' + date(data.lastSuccess) +
      ' · 最近 ' + data.activity.length + ' 条动态，' + data.originals.length + ' 篇原文'));
    if (data?.lastGap) body.append(h('p', {className:'zf-meta'}, date(data.lastGap) + ' 的采集未接上上次记录，中间可能有遗漏。'));
    this.setCount(data?.activity.length ?? 0);
    if (this.tab === 'brief') {
      if (data?.briefState === 'unavailable') body.append(h('p', {className:'zf-meta'}, '本次简报暂未生成，将自动重试。'));
      if (data?.brief) {
        body.append(h('p', {className:'zf-meta'}, '简报生成于 ' + date(data.brief.at)));
        for (const item of data.brief.items) body.append(h('article', {}, original(item.url, item.title), h('p', item.note)));
      } else if (data?.originals.length && data.briefState !== 'unavailable') body.append(h('p', {className:'zf-meta'}, '正在根据原文标题和节选整理简报。'));
      const repeated = data?.originals.filter(item => item.count > 1).slice(0,3) ?? [];
      if (repeated.length) {
        body.append(h('h3','同一原文的多条动态'));
        for (const item of repeated) body.append(h('article', {}, original(item.url,item.title), h('small', item.count + ' 条互动')));
      }
    } else for (const row of data?.activity ?? []) {
      const timing = row.actionAt ? date(row.actionAt) : row.when ? ('采集时显示「' + row.when + '」') : '采集于 ' + date(row.observed);
      const details = [row.kind, row.author ? '作者 ' + row.author : '', row.published ? '首发 ' + row.published.slice(0,10) : ''].filter(Boolean);
      body.append(h('article', {}, h('small', row.actor + ' ' + row.action + ' · ' + timing),
        original(row.url,row.title), h('small', details.join(' · '))));
    }
    if (!data?.activity.length && !status) body.append(h('p', {className:'zf-meta'}, '等待首次采集…'));
    this.setContentNodes(body);
  }
}
