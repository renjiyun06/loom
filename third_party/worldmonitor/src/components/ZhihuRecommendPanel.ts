import { fetchLocal } from '@/bootstrap/loom-layout';
import { t } from '@/services/i18n';
import { h } from '@/utils/dom-utils';
import { safeStorageGet, safeStorageRemove, safeStorageSet } from '@/utils/safe-storage';
import { Panel } from './Panel';
import { date, original } from './zhihu-discovery';
import './zhihu-recommend.css';

type Rule = { id: string; name: string; criteria: string; total: number; unread: number };
type Item = {
  id: number; url: string; title: string; kind: string; author: string;
  summary?: string | null; seenAt: number; read: boolean;
};
type Phase = 'ready' | 'pending' | 'unavailable';
type Snapshot = {
  state: 'paused' | 'waiting' | 'ready' | 'unavailable' | 'accountChanged' | 'login';
  collecting: boolean; lastSuccess: number | null; scanned: number; added: number;
  pending: number; deferred: number; analysisState: Phase | 'paused'; rules: Rule[]; rule: string | null;
  items: Item[]; more: boolean;
};
type Preview = { state: Phase; checked: number; total: number; matched: number; items: Item[] };
type View = {
  rule: string; unread: boolean; limit: number; before?: number;
  anchor?: { id: string; offset: number };
};
type Change = 'save' | 'delete' | 'read' | 'refresh' | 'login';

const pageSize = 40;
const selectionKey = 'loom-zhihu-recommend';
const positionKey = (rule: string, unread: boolean) => selectionKey + '/' + rule + (unread ? '/unread' : '/all');

function openView(rule: string, unread: boolean): View {
  try {
    const saved = JSON.parse(safeStorageGet(positionKey(rule, unread)) ?? 'null');
    if (saved && Number.isInteger(saved.limit) && saved.limit >= pageSize && saved.limit <= 1000) {
      return { rule, unread, limit: saved.limit, before: saved.before, anchor: saved.anchor };
    }
  } catch { /* Ignore stale browser preferences. */ }
  return { rule, unread, limit: pageSize };
}

function button(action: string, label: string, run: () => void, className = 'panel-filter') {
  return h('button', { type: 'button', className, dataset: { action }, onclick: run }, label) as HTMLButtonElement;
}

export class ZhihuRecommendPanel extends Panel {
  private view = openView(safeStorageGet(selectionKey) ?? '', safeStorageGet(selectionKey + '/unread') === '1');
  private data?: Snapshot;
  private refresh: HTMLButtonElement;
  private pollTimer?: number;
  private request = 0;
  private loading = false;
  private writing = false;
  private editing = false;
  private preview?: AbortController;
  private error = '';

  constructor() {
    super({ id: 'zhihu-recommend', title: t('panels.zhihu-recommend'), showCount: true, defaultRowSpan: 2 });
    this.refresh = button('refresh', '↻', () => void this.load('refresh'), 'icon-btn');
    this.refresh.setAttribute('aria-label', '刷新知乎推荐');
    this.refresh.title = '刷新知乎推荐';
    this.header.insertBefore(this.refresh, this.countEl);
    this.runWhenConnected(() => {
      void this.fetchData();
      let scrollTimer: number;
      this.content.addEventListener('scroll', () => {
        clearTimeout(scrollTimer);
        scrollTimer = window.setTimeout(() => this.remember(), 180);
      }, { signal: this.signal, passive: true });
      window.addEventListener('pagehide', () => this.remember(), { signal: this.signal });
      this.pollTimer = window.setInterval(() => {
        if (!document.hidden && !this.isCollapsed()) void this.fetchData();
      }, 15_000);
      this.signal.addEventListener('abort', () => {
        clearInterval(this.pollTimer);
        clearTimeout(scrollTimer);
        this.preview?.abort();
      }, { once: true });
    });
  }

  public async fetchData() {
    if (this.data?.state !== 'paused' && !this.loading && !this.editing) await this.load();
  }

  private async query<T>(path: string, view: View, body?: object, signal = this.signal): Promise<T> {
    const search = new URLSearchParams({ limit: String(view.limit) });
    if (view.rule) search.set('rule', view.rule);
    if (view.unread) search.set('unread', '1');
    if (view.before) search.set('before', String(view.before));
    const res = await fetchLocal('/api/loom-zhihu-recommend' + path + '?' + search, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Loom-Follow': '1', ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body), cache: 'no-store', redirect: 'error',
      signal: AbortSignal.any([this.signal, signal, AbortSignal.timeout(25_000)]),
    });
    const value = await res.json();
    if (!res.ok) throw new RequestError(value.error || '操作失败，请重试。');
    return value;
  }

  // Hold the first visible article in place even if a background batch arrives
  // above it. Persist separate positions for each rule's full and unread lists.
  private remember() {
    if (!this.view.rule || this.editing || !this.content.clientHeight || this.data?.state === 'accountChanged') return;
    const edge = this.content.querySelector('.zr-bar')?.getBoundingClientRect().bottom;
    if (edge === undefined) return;
    const row = this.content.scrollTop > 0 && Array.from(this.content.querySelectorAll<HTMLElement>('article[data-item]'))
      .find(el => el.getBoundingClientRect().bottom > edge);
    this.view.anchor = row ? { id: row.dataset.item!, offset: row.getBoundingClientRect().top - edge } : undefined;
    safeStorageSet(positionKey(this.view.rule, this.view.unread), JSON.stringify(this.view));
  }

  private async load(change?: Change, payload: object = {}, target = this.view) {
    if (this.writing || this.signal.aborted) return;
    const saving = change === 'save' || change === 'delete';
    const token = ++this.request;
    this.writing = !!change;
    this.loading = true;
    this.refresh.disabled = true;
    try {
      let data = await this.query<Snapshot>(change ? '/' + change : '', target, change ? payload : undefined);
      if (this.signal.aborted || token !== this.request) return;
      if (!change && this.data && target === this.view && !this.error && JSON.stringify(this.data) === JSON.stringify(data)) return;
      this.remember();
      // After a long absence an entire page of new posts may precede the
      // saved article. Resume from its id, with an explicit way back to today.
      const anchor = Number(target.anchor?.id);
      const oldest = data.items[data.items.length - 1];
      if (data.rule === target.rule && data.more && oldest && oldest.id > anchor) {
        target = { ...target, before: anchor + 1, limit: pageSize };
        data = await this.query<Snapshot>('', target);
        if (this.signal.aborted || token !== this.request) return;
      }
      if (change === 'delete') {
        for (const unread of [true, false]) safeStorageRemove(positionKey(this.view.rule, unread));
      }
      const rule = data.rule ?? '';
      this.view = rule === target.rule ? target : { rule, unread: target.unread, limit: pageSize };
      if (rule) {
        safeStorageSet(selectionKey, rule);
        safeStorageSet(selectionKey + '/unread', this.view.unread ? '1' : '0');
      }
      this.editing = false;
      this.data = data;
      this.error = '';
      this.render();
    } catch (error) {
      if (this.signal.aborted || token !== this.request) return;
      const message = error instanceof RequestError ? error.message : '暂时连不上本机推荐服务，请稍后重试。';
      if (saving) throw new Error(message);
      this.error = message;
      this.remember();
      this.render();
    } finally {
      if (token === this.request) {
        this.writing = this.loading = false;
        this.refresh.disabled = this.data?.state === 'paused' || this.editing || Boolean(this.data?.collecting);
      }
    }
  }

  private select(rule: string, unread: boolean) {
    this.remember();
    void this.load(undefined, {}, openView(rule, unread));
  }

  private render() {
    const data = this.data;
    if (!data) {
      this.showError(this.error, () => void this.fetchData());
      return;
    }
    const active = data.rules.find(r => r.id === this.view.rule);
    const locked = data.state === 'accountChanged';
    const prompt = data.state === 'login' || locked;
    this.setCount(locked ? 0 : active?.total ?? 0);
    const problem = this.error || (locked ? '知乎账号不匹配，请切回原账号后刷新。'
      : data.state === 'login' ? '知乎需要登录或验证，完成后请刷新。'
      : data.state === 'unavailable' ? '本轮未能读取知乎首页，将自动重试。'
      : data.analysisState === 'unavailable' ? '筛选暂时中断，将自动重试。' : '');
    if (problem) this.setDataBadge(data.lastSuccess && !locked ? 'cached' : 'unavailable', undefined, problem);
    else if (data.lastSuccess) this.setDataBadge('live', undefined, '最近采集 ' + date(data.lastSuccess));
    else this.clearDataBadge();
    this.refresh.setAttribute('aria-busy', String(data.collecting));
    this.refresh.replaceChildren(data.collecting ? h('span', { className: 'panel-summarize-spinner' }) : '↻');
    if (data.state === 'paused') {
      clearInterval(this.pollTimer);
      this.setContentNodes(h('div', { className: 'zr-status', role: 'status' }, '知乎推荐已暂停。'));
      return;
    }
    const latest = data.lastSuccess
      ? date(data.lastSuccess) + ' 采集 ' + data.scanned + ' 条 · 新增 ' + data.added + ' 篇'
      : '等待首次采集';
    const progress = [latest, data.pending && '待筛 ' + data.pending + ' 篇',
      data.deferred && data.deferred + ' 篇稍后重试'].filter(Boolean).join(' · ');
    const status = h('div', { className: 'zr-status', role: 'status' },
      problem || (data.collecting ? '正在读取知乎首页…' : progress),
      prompt && button('login', '打开知乎登录', () => void this.load('login')));
    if (locked) {
      this.setContentNodes(status);
      return;
    }

    const tabs = h('div', { className: 'panel-tabs zr-tabs', role: 'group', 'aria-label': '推荐流' },
      ...data.rules.map(rule => h('button', {
        type: 'button', className: 'panel-tab' + (rule === active ? ' active' : ''),
        dataset: { rule: rule.id }, 'aria-pressed': String(rule === active),
        'aria-label': rule.name + '，未读 ' + rule.unread + ' 篇', title: rule.name + ' · 未读 ' + rule.unread + ' 篇',
        onclick: () => this.select(rule.id, this.view.unread),
      }, h('span', {}, rule.name), h('small', {}, String(rule.unread)))));
    const controls = h('div', { className: 'zr-toolbar' },
      active && h('label', {}, h('input', {
        type: 'checkbox', name: 'unread', checked: this.view.unread,
        onchange: () => this.select(active.id, !this.view.unread),
      }), '只看未读'),
      active && button('edit', '编辑规则', () => this.edit(active)),
      button('add', '新建推荐流', () => this.edit()));
    const bar = h('div', { className: 'zr-bar' }, active && tabs, controls);
    const list = h('div', { className: 'zr-list' }, ...data.items.map(item => this.article(item)));
    if (!data.items.length) list.append(h('div', { className: 'panel-empty' },
      !active ? '新建一条推荐流，按你的标准筛选首页。' : data.pending ? '正在筛选，结果会自动出现。'
      : data.deferred ? '暂时没有可显示的内容，重试后会继续筛选。'
      : !data.lastSuccess ? '首次采集完成后，符合规则的内容会出现在这里。'
      : this.view.unread ? '没有未读内容。' : '暂无符合这条规则的内容。'));
    if (data.more) list.append(button('more', '加载更多', () => {
      this.remember();
      const target = this.view.limit < 1000 ? { ...this.view, limit: this.view.limit + pageSize }
        : { rule: this.view.rule, unread: this.view.unread, before: data.items[data.items.length - 1]?.id, limit: pageSize };
      void this.load(undefined, {}, target);
    }));
    if (this.view.before) controls.prepend(button('latest', '回到最新', () => {
      void this.load(undefined, {}, { rule: this.view.rule, unread: this.view.unread, limit: pageSize });
    }));

    const focused = this.content.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const onRow = focused?.closest<HTMLElement>('article')?.dataset.item;
    this.setContentNodes(bar, status, list);
    const selected = tabs.querySelector<HTMLElement>('.active');
    if (selected) tabs.scrollLeft = selected.offsetLeft - (tabs.clientWidth - selected.offsetWidth) / 2;
    const anchor = this.view.anchor;
    const rows = Array.from(list.querySelectorAll<HTMLElement>('article'));
    const match = anchor && (rows.find(el => Number(el.dataset.item) <= Number(anchor.id)) ?? rows[rows.length - 1]);
    if (match) {
      const offset = match.dataset.item === anchor.id ? anchor.offset : 0;
      this.content.scrollTop += match.getBoundingClientRect().top - bar.getBoundingClientRect().bottom - offset;
    } else if (!anchor) this.content.scrollTop = 0;
    if (focused) {
      const same = Array.from(this.content.querySelectorAll<HTMLElement>('button, input, a')).find(el =>
        el.tagName === focused.tagName && el.dataset.action === focused.dataset.action &&
        el.dataset.rule === focused.dataset.rule && el.closest<HTMLElement>('article')?.dataset.item === onRow);
      (same ?? selected)?.focus({ preventScroll: true });
    }
  }

  private article(item: Item) {
    const link = original(item.url, item.title);
    const mark = (read: boolean) => void this.load('read', { id: item.id, read });
    if (!item.read && link instanceof HTMLAnchorElement) {
      link.addEventListener('click', () => mark(true));
      link.addEventListener('auxclick', event => { if (event.button === 1) mark(true); });
    }
    const action = button('read', item.read ? '标为未读' : '标为已读', () => mark(!item.read), 'zr-toggle');
    action.setAttribute('aria-label', action.textContent + ' · ' + item.title);
    const summary = item.summary?.trim();
    return h('article', { className: 'zr-card', dataset: { item: String(item.id), read: String(item.read) } },
      link, h('div', { className: summary ? 'zr-summary' : 'zr-summary zr-note' },
        summary || (item.kind === '视频' ? '视频暂无文字总结' : '待全文复核')),
      h('div', { className: 'zr-byline' }, h('span', {}, [item.author, item.kind, date(item.seenAt) + ' 收录'].filter(Boolean).join(' · ')), action));
  }

  private edit(rule?: Rule) {
    if (this.writing) return;
    this.remember();
    ++this.request; // A poll already in flight must not replace a draft.
    this.loading = false;
    this.editing = this.refresh.disabled = true;
    const name = h('input', {
      name: 'name', type: 'text', required: true, maxlength: 24, value: rule?.name ?? '', placeholder: '例如，数学',
    }) as HTMLInputElement;
    const criteria = h('textarea', {
      name: 'criteria', rows: 3, maxlength: 500, required: true,
      placeholder: '想看直观推导、证明与数学应用，跳过刷题广告。',
    }, rule?.criteria ?? '') as HTMLTextAreaElement;
    const result = h('div', { className: 'zr-preview', role: 'status' });
    const warning = h('div', { className: 'zr-warning', role: 'alert' });
    const stopPreview = () => {
      this.preview?.abort();
      this.preview = undefined;
      preview.textContent = '预览';
      result.replaceChildren();
    };
    const cancel = button('cancel', '取消', () => {
      if (this.writing) return;
      stopPreview();
      this.editing = false;
      this.refresh.disabled = !!this.data?.collecting;
      this.render();
      this.content.querySelector<HTMLElement>(rule ? '[data-action=edit]' : '[data-action=add]')?.focus({ preventScroll: true });
    });
    const preview = button('preview', '预览', () => {
      if (this.preview) { stopPreview(); return; }
      if (!criteria.value.trim()) { criteria.focus(); return; }
      this.preview = new AbortController();
      preview.textContent = '停止预览';
      void this.showPreview(criteria.value.trim(), result, preview, this.preview);
    });
    criteria.addEventListener('input', stopPreview);
    const save = h('button', { type: 'submit', className: 'panel-filter zr-save', dataset: { action: 'save' } }, '保存');
    const confirm = h('div', { className: 'zr-confirm', hidden: true },
      h('span', {}, '删除「' + rule?.name + '」？其他推荐流不受影响。'),
      button('confirm-delete', '确认删除', () => void submit(true)),
      button('keep', '保留', () => { confirm.hidden = true; remove.focus(); }));
    const remove = button('delete', '删除', () => {
      stopPreview();
      confirm.hidden = false;
      confirm.querySelector<HTMLElement>('[data-action=keep]')?.focus();
    });
    const form = h('form', { className: 'zr-form', 'aria-label': rule ? '编辑规则' : '新建推荐流' },
      h('label', {}, '推荐流名称', name), h('label', {}, '筛选标准', criteria),
      h('div', { className: 'zr-note' }, '预览最新 50 篇中已读到全文的内容。保存后回筛近 30 天，并持续筛选新内容。'),
      h('div', { className: 'zr-buttons' }, preview, save, cancel, rule && remove), confirm, warning, result);
    const submit = async (deleting: boolean) => {
      if (this.writing) return;
      const title = name.value.trim(), text = criteria.value.trim();
      if (!deleting && (!title || !text)) {
        warning.textContent = '请填写名称和筛选标准。';
        (title ? criteria : name).focus();
        return;
      }
      stopPreview();
      warning.textContent = '';
      const controls = form.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>('input, textarea, button');
      controls.forEach(el => { el.disabled = true; });
      try {
        await this.load(deleting ? 'delete' : 'save',
          deleting ? { id: rule!.id } : { id: rule?.id, name: title, criteria: text },
          { rule: this.view.rule, unread: false, limit: pageSize });
        if (!this.signal.aborted) this.content.querySelector<HTMLElement>('.panel-tab.active, [data-action=add]')?.focus({ preventScroll: true });
      } catch (error) {
        warning.textContent = (error as Error).message;
        controls.forEach(el => { el.disabled = false; });
      }
    };
    form.addEventListener('submit', event => { event.preventDefault(); void submit(false); });
    form.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.isComposing) {
        event.stopPropagation();
        if (!confirm.hidden) confirm.hidden = true;
        else cancel.click();
      }
    });
    this.setContentNodes(form);
    this.content.scrollTop = 0;
    name.focus({ preventScroll: true });
  }

  private async showPreview(criteria: string, result: HTMLElement, button: HTMLElement, controller: AbortController) {
    const { signal } = controller;
    result.textContent = '正在筛选…';
    try {
      while (!signal.aborted) {
        const data = await this.query<Preview>('/preview', this.view, { criteria }, signal);
        if (signal.aborted) return;
        if (data.state === 'unavailable') {
          result.textContent = '暂时无法预览，稍后可重试。';
          return;
        }
        result.replaceChildren(h('div', {}, data.state === 'pending' ? '正在筛选 ' + data.checked + ' / ' + data.total + ' 篇' :
          !data.checked ? '暂时没有可预览的全文。' :
            '已按全文筛选 ' + data.checked + ' 篇，符合 ' + data.matched + ' 篇' +
            (data.checked < data.total ? '。另有 ' + (data.total - data.checked) + ' 篇未筛选。' : '。')),
        ...data.items.slice(0, 5).map(item => original(item.url, item.title)));
        if (data.state === 'ready') return;
        await new Promise(resolve => setTimeout(resolve, 4000));
      }
    } catch (error) {
      if (!signal.aborted) result.textContent = error instanceof RequestError ? error.message : '预览失败，请稍后重试。';
    } finally {
      if (controller === this.preview) {
        this.preview = undefined;
        button.textContent = '预览';
      }
    }
  }
}

class RequestError extends Error {}
