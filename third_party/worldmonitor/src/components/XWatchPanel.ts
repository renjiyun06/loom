import { fetchLocal } from '@/bootstrap/loom-layout';
import { t } from '@/services/i18n';
import { h } from '@/utils/dom-utils';
import { Panel } from './Panel';
import './x-watch.css';

type Feed = 'following' | 'community' | 'discovery';
type Post = { url: string; author: string; via: string; published: number; partial: boolean; sources: Feed[] };
type Card = {
  id: string; title: string; summary: string; why: string; caveat: string; change: string;
  kind: string; at: number; read: boolean; watched: boolean; sources: Post[];
  news?: { title: string; url: string }; github: string[];
};
type Result = {
  state: 'ready' | 'checking' | 'login' | 'accountChanged' | 'unavailable';
  busy: boolean; pending: number; analysisError: boolean; lastSuccess: number; scanned: number;
  coverage?: { first: boolean; at: number; inserted: number; gap: boolean; oldest: number | null } | null;
  sources: Feed[]; items: Card[]; reduced: Pick<Card,'id'|'title'>[];
};
type Feedback = { id: string; field: 'watched' | 'read' | 'less'; value: boolean };
const labels = { following: '关注', community: 'RAG 社区', discovery: '推荐' };
const stamp = (at: number) => new Date(at).toLocaleString('zh-CN', {
  month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false, timeZone:'Asia/Shanghai',
});
const action = (label: string, run: () => void, name: string) =>
  h('button', {type:'button', className:'xw-action', dataset:{action:name}, onclick:run}, label);
const link = (name: string, url: string) => h('a', {
  href: /^https:\/\//i.test(url) ? url : undefined, target:'_blank', rel:'noopener noreferrer', referrerPolicy:'no-referrer',
}, name);

export class XWatchPanel extends Panel {
  private data?: Result;
  private tab: '精选' | '跟踪' | '少看' = '精选';
  private refresh: HTMLButtonElement;
  private writing = false;
  private loading = false;
  private version = 0;
  private notice = '';

  constructor() {
    super({id:'x-watch', title:t('panels.x-watch'), showCount:true, defaultRowSpan:3});
    this.refresh = action('↻', () => void this.load('refresh'), 'refresh') as HTMLButtonElement;
    this.refresh.className = 'icon-btn';
    this.refresh.title = '刷新 X 动态';
    this.refresh.setAttribute('aria-label', this.refresh.title);
    this.header.insertBefore(this.refresh, this.countEl);
    this.runWhenConnected(() => {
      void this.fetchData();
      const timer = window.setInterval(() => {
        if (!document.hidden && !this.isCollapsed()) void this.fetchData();
      }, 15000);
      this.signal.addEventListener('abort', () => clearInterval(timer), {once:true});
    });
  }

  public async fetchData() {
    if (!this.loading) await this.load();
  }

  private async load(change?: 'refresh' | 'feedback', input?: Feedback) {
    if (this.writing || this.signal.aborted) return;
    const version = ++this.version;
    this.writing = !!change;
    this.loading = this.refresh.disabled = true;
    try {
      const res = await fetchLocal('/api/loom-x-watch' + (change ? '/' + change : ''), {
        method:change ? 'POST' : 'GET', headers:{'X-Loom-Watch':'1', ...(change && {'Content-Type':'application/json'})},
        body:change ? JSON.stringify(input ?? {}) : undefined, cache:'no-store', redirect:'error',
        signal:AbortSignal.any([this.signal, AbortSignal.timeout(20000)]),
      });
      if (!res.ok) throw Error();
      const next: Result = await res.json();
      if (this.signal.aborted || version !== this.version) return;
      if (!change && !this.notice && JSON.stringify(next) === JSON.stringify(this.data)) return;
      this.data = next;
      this.notice = '';
      this.renderWatch();
    } catch {
      if (this.signal.aborted || version !== this.version) return;
      this.notice = change === 'feedback' ? '保存失败，请重试。' : '暂时无法连接 X 动态服务。';
      if (this.data) this.renderWatch();
      else this.showError(this.notice, () => void this.fetchData());
    } finally {
      if (version === this.version) {
        this.loading = this.writing = false;
        this.refresh.disabled = !!this.data?.busy;
      }
    }
  }

  private card(c: Card) {
    const save = (field: Feedback['field'], value: boolean) => void this.load('feedback', {id:c.id,field,value});
    const primary = c.sources[0]!;
    const title = link(c.title, primary.url);
    title.className = 'xw-title';
    title.addEventListener('click', () => { if (!c.read) save('read',true); });
    const feeds = [...new Set(c.sources.flatMap(post => post.sources))].map(k => labels[k]);
    const refs = h('details',{className:'xw-links'},
      h('summary',{},'原帖与资料 · ' + (c.sources.length + c.github.length + Number(!!c.news))),
      ...c.sources.map(p => h('div',{},link('@' + p.author, p.url), ' · ' + stamp(p.published),
        p.partial && ' · 节选', p.via && ' · ' + p.via + ' 转发')),
      c.news && link('相关新闻 · ' + c.news.title,c.news.url),
      ...c.github.map(repo => link('GitHub 热门 · ' + repo,'https://github.com/' + repo)));
    return h('article',{className:'xw-card',dataset:{id:c.id, read:String(c.read)}},
      h('div',{className:'xw-meta'}, h('b',{},c.kind), feeds.join(' / ') + ' · @' + primary.author,
        h('time',{},c.change ? '更新 ' + stamp(c.at) : stamp(primary.published))),
      title,
      c.change && h('p',{className:'xw-change'},h('strong',{},'新进展 '), c.change),
      h('p',{},c.summary), h('p',{},h('strong',{},'看点 '),c.why),
      h('p',{className:'xw-note'},c.caveat),
      h('div',{className:'xw-tools'},refs,
        action(c.watched ? '取消跟踪' : '继续跟踪',()=>save('watched',!c.watched),'track'),
        action('少看这类',()=>save('less',true),'less'),
        action(c.read ? '标为未读' : '标为已读',()=>save('read',!c.read),'read')));
  }

  private renderWatch(reset = false) {
    const data = this.data!;
    const offset = reset ? 0 : this.content.scrollTop;
    const expanded = new Set([...this.content.querySelectorAll('details[open]')].map(d => d.closest('article')?.dataset.id));
    const blocked = data.state === 'login' || data.state === 'accountChanged';
    const coverage = data.coverage;
    const stampText = coverage
      ? stamp(coverage.at) + (coverage.first ? ' 回补' : ' 采集') + ' · 新增 ' + coverage.inserted + ' 条动态'
      : data.lastSuccess ? stamp(data.lastSuccess) + ' 更新 · ' + data.scanned + ' 条动态' : '';
    const gap = coverage?.gap
      ? (coverage.oldest ? '已读至 ' + stamp(coverage.oldest) + '，' : '') + '尚未补齐，稍后重试。' : '';
    const status = this.notice || (data.state === 'accountChanged' ? 'X 账号已更换。请在 main 浏览器切回原账号后刷新。'
      : data.state === 'login' ? '请在 main 浏览器登录 X 后刷新。'
      : data.state === 'unavailable' ? '暂时无法读取 X，稍后自动重试。'
      : data.analysisError ? '本轮研判未完成，稍后重试。'
      : data.pending ? 'Luna 正在研判 ' + data.pending + ' 条候选'
      : data.busy || data.state === 'checking' ? '正在读取 X 关注流…' : '');
    const items = data.items.filter(c => this.tab !== '跟踪' || c.watched);
    this.setCount(data.items.filter(c => !c.read).length);
    const tabs = h('div',{className:'panel-tabs xw-tabs'},...(['精选','跟踪','少看'] as const).map(name =>
      h('button',{type:'button',className:'panel-tab' + (name === this.tab ? ' active' : ''),
        'aria-pressed':String(this.tab === name), onclick:()=>{ this.tab=name; this.renderWatch(true); }},name)));
    const list = this.tab === '少看' ? data.reduced.map(c=>h('div',{className:'xw-reduced'},c.title,
      action('恢复',()=>void this.load('feedback',{id:c.id,field:'less',value:false}),'restore'))) : items.map(c=>this.card(c));
    const empty = this.tab === '少看' ? '没有隐藏的内容。' : this.tab === '跟踪' ? '点「继续跟踪」在这里查看后续。'
      : '暂时没有值得跟进的新内容。';
    this.setContentNodes(tabs, h('div',{className:'xw-status',role:'status'},
      [status,blocked ? '' : gap,blocked ? '' : stampText,blocked ? '' : data.sources.map(k=>labels[k]).join(' / ')].filter(Boolean).join(' · ')),
      ...(!blocked && list.length ? list : !status ? [h('p',{className:'xw-status'},empty)] : []));
    for (const d of this.content.querySelectorAll('details')) if (expanded.has(d.closest('article')?.dataset.id)) d.open=true;
    this.content.scrollTop = offset;
  }
}
