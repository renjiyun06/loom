import { fetchLocal } from '@/bootstrap/loom-layout';
import { t } from '@/services/i18n';
import { h } from '@/utils/dom-utils';
import { Panel } from './Panel';
import './x-watch.css';

type Post = { url: string; author: string; published: number };
type Card = {
  id: string; title: string; summary: string; why: string; change: string;
  rule?: string; reason?: string; reviewed?: boolean;
  kind: string; at: number; read: boolean; sources: Post[];
};
type Result = {
  state: 'ready' | 'checking' | 'login' | 'accountChanged' | 'unavailable';
  busy: boolean; items: Card[]; criteria?: Record<string, string>;
};
type ReadFeedback = { id: string; field: 'read'; value: boolean };
type Row = { at: number; node: HTMLElement; sync: (card: Card) => void };
const stamp = (at: number) => new Date(at).toLocaleString('zh-CN', {
  month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false, timeZone:'Asia/Shanghai',
});
const action = (label: string, run: () => void, name: string) =>
  h('button', {type:'button', className:'xw-action', dataset:{action:name}, onclick:run}, label);
const link = (name: string, url: string) => h('a', {
  href: /^https:\/\//i.test(url) ? url : undefined, target:'_blank', rel:'noopener noreferrer', referrerPolicy:'no-referrer',
}, name);

export class XWatchPanel extends Panel {
  // A new revision has the same id but a new publication time. Reading it is
  // independent of accepting the next batch into the visible list.
  private latest = new Map<string, Card>();
  private criteria: Record<string, string> = {};
  private rows = new Map<string, Row>();
  private refresh: HTMLButtonElement;
  private updates = h('button', {type:'button', className:'xw-updates', hidden:true,
    dataset:{action:'updates'}, 'aria-live':'polite', title:'回到顶部查看更新',
    onclick:() => this.showLatest()});
  private busy = false;
  private writing = false;
  private loading = false;
  private version = 0;

  constructor() {
    super({id:'x-watch', title:t('panels.x-watch'), showCount:true, trackActivity:false, defaultRowSpan:3});
    this.refresh = action('↻', () => void this.load('refresh'), 'refresh') as HTMLButtonElement;
    this.refresh.className = 'icon-btn';
    this.refresh.title = '刷新 X 动态';
    this.refresh.setAttribute('aria-label', this.refresh.title);
    this.header.insertBefore(this.updates, this.countEl);
    this.header.insertBefore(this.refresh, this.countEl);
    if (this.countEl) this.countEl.title = '未读数';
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

  private async load(change?: 'refresh' | 'feedback', input?: ReadFeedback) {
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
      this.busy = next.busy;
      this.receive(next);
    } catch {
      if (this.signal.aborted || version !== this.version) return;
      const notice = change === 'feedback' ? '保存失败，请重试。' : '暂时无法连接 X 动态服务。';
      if (this.rows.size) this.setErrorState(true, notice);
      else this.showError(notice, () => void this.fetchData());
    } finally {
      if (version === this.version) {
        this.loading = this.writing = false;
        this.refresh.disabled = this.busy;
      }
    }
  }

  private card(c: Card): Row {
    const setRead = (value: boolean) => {
      // A pending revision should remain unread when opening its predecessor.
      if (this.latest.get(c.id)?.at !== c.at) paintRead(value);
      else void this.load('feedback', {id:c.id,field:'read',value});
    };
    const primary = c.sources[0]!;
    const title = link(c.title, primary.url);
    title.className = 'xw-title';
    title.addEventListener('click', () => { if (node.dataset.read === 'false') setRead(true); });
    // Match the post opened by the title, including for reposts and merged cards.
    const author = /^\w{1,15}$/.test(primary.author || '')
      ? link('@' + primary.author, 'https://x.com/' + primary.author) : null;
    if (author) {
      author.className = 'xw-author';
      author.title = '打开 @' + primary.author + ' 的 X 主页';
      author.setAttribute('aria-label', author.title);
    }
    const toggle = action('',()=>setRead(node.dataset.read !== 'true'),'read');
    const reason = h('p',{className:'xw-reason',hidden:true});
    const node = h('article',{className:'xw-card',dataset:{id:c.id}},
      h('div',{className:'xw-heading'}, h('span',{className:'xw-kind'},c.kind),title),
      c.change && h('p',{className:'xw-change'},h('strong',{},'新进展 '), c.change),
      h('p',{},c.summary), h('p',{},h('strong',{},'看点 '),c.why),
      reason,
      h('div',{className:'xw-tools'},author,
        h('time',{},c.change ? '更新 ' + stamp(c.at) : stamp(primary.published)),toggle));
    const paintRead = (value: boolean) => {
      if (node.dataset.read === String(value)) return;
      node.dataset.read = String(value);
      toggle.textContent = value ? '标为未读' : '标为已读';
    };
    const sync = (current: Card) => {
      paintRead(current.read);
      // Legacy reason text described a possible use. Wait for a rule and
      // supporting evidence before presenting anything as a selection reason.
      if (reason.hidden && current.reviewed !== undefined && current.rule && current.reason) {
        const label = current.reviewed ? '入选理由（复核）' : '入选理由';
        reason.append(h('strong',{title:current.reviewed
          ? '旧卡依据留存的原帖和卡片资料重新核对' : 'Luna 选中这条动态时记录的筛选依据'},label),
          ' ',h('span',{className:'xw-rule',title:this.criteria[current.rule]},current.rule),' · ',current.reason);
        reason.hidden = false;
      }
    };
    sync(c);
    return {at:c.at, node, sync};
  }

  private receive(data: Result) {
    const blocked = data.state === 'login' || data.state === 'accountChanged';
    const items = blocked ? [] : data.items;
    this.criteria = data.criteria ?? {};
    this.latest = new Map(items.map(c => [c.id, c]));
    const unread = items.filter(c => !c.read).length;
    if (this.countEl?.textContent !== String(unread)) this.setCount(unread);
    if (!items.length) {
      this.rows.clear();
      this.updates.hidden = true;
      const message = data.state === 'accountChanged' ? 'X 账号已更换。请在 main 浏览器切回原账号后刷新。'
        : data.state === 'login' ? '请在 main 浏览器登录 X 后刷新。'
        : data.state === 'unavailable' ? '暂时无法读取 X，稍后自动重试。'
        : data.state === 'checking' ? '' : '暂时没有值得跟进的新内容。';
      this.setContentNodes(message && h('p',{className:'xw-status',role:'status'},message));
      return;
    }

    // Neither polling nor a feedback response should move the reader's card.
    this.clearErrorState();
    // Scroll anchoring normally keeps the first visible card still. If someone
    // is using the keyboard, keep their focused link/button still instead.
    const focused = this.content.querySelector<HTMLElement>('.xw-card :focus');
    const top = focused?.getBoundingClientRect().top;
    for (const [id, row] of this.rows) {
      const current = this.latest.get(id);
      if (!current) {
        row.node.remove();
        this.rows.delete(id);
      } else if (current.at === row.at) row.sync(current);
    }
    if (focused?.isConnected && top !== undefined) {
      const delta = focused.getBoundingClientRect().top - top;
      if (delta) this.content.scrollTop += delta;
    }
    if (!this.rows.size) return this.showLatest();
    const count = items.filter(c => this.rows.get(c.id)?.at !== c.at).length;
    this.updates.hidden = count === 0;
    const label = '↑ ' + count + ' 条更新';
    if (count && this.updates.textContent !== label) {
      this.updates.replaceChildren('↑ ' + count, h('span',{},' 条更新'));
      this.updates.setAttribute('aria-label', '查看 ' + count + ' 条更新');
    }
  }

  private showLatest() {
    const initial = this.rows.size === 0;
    const next = new Map<string, Row>();
    for (const c of this.latest.values()) {
      let row = this.rows.get(c.id);
      if (row?.at !== c.at) {
        row = this.card(c);
        if (!initial) row.node.classList.add('xw-new');
      } else row.node.classList.remove('xw-new');
      next.set(c.id, row);
    }
    this.rows = next;
    this.updates.hidden = true;
    this.setContentNodes(...Array.from(next.values(), row => row.node));
    this.content.scrollTop = 0;
    if (!initial) this.content.focus({preventScroll:true});
  }
}
