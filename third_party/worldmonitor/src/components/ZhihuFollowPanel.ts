import { Panel } from './Panel';
import { fetchLocal } from '@/bootstrap/loom-layout';
import { t } from '@/services/i18n';
import { h } from '@/utils/dom-utils';
import { date, original, ZhihuDiscovery, type Discovery, type Feedback } from './zhihu-discovery';
import './zhihu-follow.css';

type Story = { url:string; title:string; kind:string; excerpt:string; count:number };
type Activity = { actor:string; action:string; observed:number; actionAt:number | null; when:string; author:string; published:string } & Omit<Story, 'count'>;
type Snapshot = {
  state:string; collecting:boolean; lastSuccess:number | null; lastGap:number | null;
  briefState:string | null;
  discovery?:Discovery;
  activity:Activity[]; originals:Story[]; brief:{at:number; items:{url:string; title:string; note:string}[]} | null;
};
const tabs = {posts:'值得看的帖子', people:'值得留意的人', feed:'动态'};
type Tab = keyof typeof tabs;

export class ZhihuFollowPanel extends Panel {
  private current?: Snapshot;
  private tab: Tab = 'posts';
  private briefOpen = false;
  private readonly discovery?: ZhihuDiscovery;
  private requestId = 0;
  private saving = false;
  private busy = false;
  private error = '';
  private readonly briefButton: HTMLElement;
  private readonly refreshButton: HTMLElement;

  private readonly endpoint: string;
  private readonly feedName: string;

  constructor(id: 'zhihu-follow' | 'zhihu-self' = 'zhihu-follow') {
    super({id, title:t(id === 'zhihu-self' ? 'panels.zhihu-self' : 'panels.zhihu-follow'), showCount:true});
    this.endpoint = '/api/loom-' + id;
    this.feedName = id === 'zhihu-self' ? '我的动态' : '关注动态';
    if (id === 'zhihu-follow') this.discovery = new ZhihuDiscovery(value => void this.load(value));
    this.refreshButton = h('button', {
      type:'button', className:'icon-btn', title:'刷新' + this.feedName, 'aria-label':'刷新' + this.feedName,
      onclick:() => void this.load('refresh'),
    }, '↻');
    this.briefButton = h('button', {
      type:'button', className:'panel-summarize-btn', title:'查看个人简报', 'aria-label':'个人简报',
      'aria-controls':this.content.id, 'aria-expanded':'false',
      onclick:() => this.toggleBrief(),
    }, '✨');
    this.header.insertBefore(this.refreshButton, this.countEl);
    this.header.insertBefore(this.briefButton, this.countEl);
    this.runWhenConnected(() => {
      void this.fetchData();
      const timer = window.setInterval(() => { if (!document.hidden) void this.fetchData(); }, 15_000);
      this.signal.addEventListener('abort', () => clearInterval(timer), {once:true});
    });
  }

  private toggleBrief() {
    this.briefOpen = !this.briefOpen;
    this.briefButton.setAttribute('aria-expanded', String(this.briefOpen));
    this.briefButton.title = this.briefOpen ? '返回' + this.feedName : '查看个人简报';
    this.render();
    this.content.scrollTop = 0;
    this.briefButton.focus({preventScroll:true});
  }

  public fetchData() { return this.load(); }

  private markSaving(saving: boolean) {
    this.saving = saving;
    this.content.querySelectorAll('.zh-discovery .panel-filter').forEach(button => {
      button.setAttribute('aria-disabled', String(saving));
    });
  }

  private async load(action?: 'refresh' | 'login' | Feedback) {
    const feedback = typeof action === 'object';
    if (this.saving || (this.busy && !feedback) || this.signal.aborted) return;
    // A feedback POST supersedes an in-flight poll, never the reverse.
    const request = ++this.requestId;
    this.busy = true;
    if (feedback) this.markSaving(true);
    try {
      const response = await fetchLocal(this.endpoint + (feedback ? '/feedback' : action ? '/' + action : ''), {
        method:action ? 'POST' : 'GET', headers:{'X-Loom-Follow':'1', ...(feedback ? {'Content-Type':'application/json'} : {})},
        body: feedback ? JSON.stringify(action) : undefined, cache:'no-store', redirect:'error',
        signal:AbortSignal.any([this.signal, AbortSignal.timeout(25_000)]),
      });
      if (!response.ok) throw Error();
      const data = await response.json() as Snapshot;
      if (this.signal.aborted || request !== this.requestId) return;
      if (JSON.stringify(this.current) !== JSON.stringify(data) || this.error) {
        this.current = data;
        this.error = '';
        this.render();
      }
    } catch {
      if (!this.signal.aborted && request === this.requestId) {
        this.error = feedback ? '反馈未确认，请刷新后重试。' : '暂时连不上本机采集服务';
        this.render();
      }
    } finally {
      if (request === this.requestId) {
        this.busy = false;
        if (feedback) this.markSaving(false);
      }
    }
  }

  private render() {
    const data = this.current;
    const discovery = this.discovery && data?.discovery;
    const view = this.briefOpen ? 'brief' : discovery ? this.tab : 'feed';
    const status = this.error || (data?.state === 'login' ? '知乎需要登录或验证，采集已暂停。' :
      data?.state === 'accountChanged' ? '请切回原来的知乎账号，再点刷新。' :
      data?.state === 'unavailable' ? '这次未能读取' + this.feedName + '，将自动重试。' : '');
    const collecting = !this.error && Boolean(data?.collecting);
    this.refreshButton.toggleAttribute('disabled', collecting);
    this.refreshButton.setAttribute('aria-busy', String(collecting));
    this.refreshButton.title = collecting ? '正在采集' + this.feedName : '刷新' + this.feedName;
    this.refreshButton.setAttribute('aria-label', this.refreshButton.title);
    this.refreshButton.replaceChildren(collecting ? h('span', {className:'panel-summarize-spinner', 'aria-hidden':'true'}) : '↻');
    if (status) this.setDataBadge(data?.lastSuccess ? 'cached' : 'unavailable', undefined, status);
    else if (data?.state === 'ready' && data.lastSuccess) this.setDataBadge('live', undefined, '最近采集 ' + date(data.lastSuccess));
    else this.clearDataBadge();
    this.setCount(view === 'posts' || view === 'people' ? discovery![view].length : data?.activity.length ?? 0);
    if (this.error && !data) {
      this.showError(this.error, () => void this.load());
      return;
    }
    const body = h('div');
    if (status) body.append(h('div', {className:'item-snippet',role:'status'}, status));
    if (data?.state === 'login' || data?.state === 'accountChanged') body.append(h('button', {type:'button', className:'panel-error-retry-btn',
      onclick:() => void this.load('login')}, '打开知乎登录'), h('span', {className:'item-time'}, ' 完成后点 ↻ 刷新'));
    if (data?.lastSuccess && (view === 'feed' || view === 'brief')) body.append(h('div', {className:'item-time'}, '最近采集 ' + date(data.lastSuccess) +
      ' · ' + data.activity.length + ' 条动态，' + data.originals.length + ' 篇原文'));
    if (data?.lastGap) body.append(h('div', {className:'item-time'}, date(data.lastGap) + ' 的采集未接上上次记录，中间可能有遗漏。'));
    if (view === 'posts' || view === 'people') {
      body.append(this.discovery!.render(discovery!, view));
    } else if (view === 'brief') {
      body.append(h('div', {className:'panel-summary'}, h('div', {className:'panel-summary-content'},
        h('div', {className:'panel-summary-text'}, '个人简报',
          data?.brief && h('div', {className:'item-time'}, '生成于 ' + date(data.brief.at))),
        h('button', {type:'button', className:'panel-summary-close', title:'返回' + this.feedName, 'aria-label':'返回' + this.feedName,
          onclick:() => this.toggleBrief()}, '×'))));
      if (data?.briefState === 'unavailable') body.append(h('div', {className:'item-snippet'}, '本次简报暂未生成，将自动重试。'));
      if (data?.brief) {
        for (const item of data.brief.items) body.append(h('article', {className:'item'}, original(item.url, item.title), h('div', {className:'item-snippet'}, item.note)));
      } else if (data?.originals.length && data.briefState !== 'unavailable') body.append(h('div', {className:'panel-empty'}, '正在根据原文标题和节选整理简报。'));
      const repeated = data?.originals.filter(item => item.count > 1).slice(0,3) ?? [];
      if (repeated.length) {
        body.append(h('h3', {className:'item-source'}, '同一原文的多条动态'));
        for (const item of repeated) body.append(h('article', {className:'item'}, original(item.url,item.title),
          h('div', {className:'item-time'}, item.count + ' 条互动')));
      }
    } else for (const row of data?.activity ?? []) {
      const timing = row.actionAt ? date(row.actionAt) : row.when ? ('采集时显示「' + row.when + '」') : '采集于 ' + date(row.observed);
      const details = [timing, row.author ? '作者 ' + row.author : '', row.published ? '首发 ' + row.published.slice(0,10) : ''].filter(Boolean);
      body.append(h('article', {className:'item'},
        h('div', {className:'item-source'}, h('bdi', {}, row.actor), row.action,
          h('span', {className:'wm-badge wm-badge--neutral'}, row.kind)),
        original(row.url,row.title), h('div', {className:'item-time'}, details.join(' · '))));
    }
    if ((view === 'feed' || view === 'brief') && !data?.activity.length && !status) body.append(h('div', {className:'panel-empty'}, data?.state === 'ready' ? '知乎当前没有可显示的动态。' : '等待首次采集…'));
    const menu = discovery && !this.briefOpen && h('div', {className:'panel-tabs zh-tabs', role:'group', 'aria-label':'知乎关注'},
      ...(Object.keys(tabs) as Tab[]).map(tab => h('button', {
        type:'button', className:'panel-tab' + (tab === view ? ' active' : ''), 'aria-pressed':String(tab === view),
        'aria-controls':this.content.id, dataset:{control:tab},
        onclick:() => {
          this.tab = tab;
          this.render();
          this.content.scrollTop = 0;
        },
      }, tabs[tab])));
    // The server may re-rank a row immediately after voting. Keep the
    // button under the reader’s finger and keyboard focus on that row.
    const active = this.content.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const key = active?.dataset.control;
    const row = active?.closest<HTMLElement>('[data-row]')?.dataset.row;
    const top = active?.getBoundingClientRect().top;
    this.setContentNodes(menu, body);
    if (this.saving) this.markSaving(true);
    if (key && top != null) {
      const same = [...this.content.querySelectorAll<HTMLElement>('[data-control]')].find(el =>
        el.dataset.control === key && el.closest<HTMLElement>('[data-row]')?.dataset.row === row);
      if (same) {
        same.focus({preventScroll:true});
        if (row) this.content.scrollTop += same.getBoundingClientRect().top - top;
      }
    }
  }
}
