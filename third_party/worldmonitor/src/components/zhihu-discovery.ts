import { h } from '@/utils/dom-utils';
import { validateUrl } from '@/utils/sanitize';

export type Feedback = {
  target: 'topic' | 'post' | 'person';
  id: string;
  value: 'useful' | 'less' | null;
};
type Insight = {
  claim: string; evidence: string; delta: string; comparedUrl?: string;
  news?: { url: string; title: string; reason: string };
};
type Item = {
  url: string; title: string; kind: string; author: string; signals: string[];
  text: string; scope: 'body' | 'excerpt' | 'title'; insight?: Insight; feedback: Feedback['value'];
};
type Entry = {
  id: string; url: string; reason: string; peopleCount: number; postCount: number;
  items: Item[]; feedback: Feedback['value'];
};
type Topic = Entry & { title: string; kind: string; unusual: boolean; updatedAt: number };
type Person = Entry & { role: 'author' | 'curator'; name: string; followed: boolean | null; days: number };
export type Discovery = {
  activityCount: number; postCount: number; windowDays: number; historyDays: number;
  analysisState: string; posts: Topic[]; people: Person[];
};

export const date = (value: number) => new Date(value).toLocaleString('zh-CN', {
  month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', hour12:false,
});

function link(url: string, title: string, className: string) {
  return url ? h('a', {className, href:url, target:'_blank', rel:'noopener noreferrer', referrerpolicy:'no-referrer'}, title)
    : h('span', {className}, title);
}

export function original(url: string, title: string, className = 'item-title') {
  const valid = /^https:\/\/(?:www\.zhihu\.com\/(?:question\/\d+(?:\/answer\/\d+)?|(?:pin|zvideo)\/\d+)|zhuanlan\.zhihu\.com\/p\/\d+)$/.test(url);
  return link(valid ? url : '', title, className);
}

const labels = {
  topic: {useful:'追这个问题', less:'少看此题'},
  post: {useful:'有用', less:'没帮助'},
  person: {useful:'留意', less:'少看此人'},
};
const scope = {body:'据正文', excerpt:'据节选', title:'仅标题'};
const line = (...parts: string[]) => parts.filter(Boolean).join(' · ');

export class ZhihuDiscovery {
  private readonly open = new Set<string>();

  constructor(private readonly submit: (feedback: Feedback) => void) {}

  private feedback(target: Feedback['target'], id: string, current: Feedback['value'], label: string) {
    return h('div', {className:'panel-filters', role:'group', 'aria-label':label},
      ...(['useful','less'] as const).map(value => {
        const selected = current === value;
        return h('button', {type:'button', className:'panel-filter', 'aria-pressed':String(selected),
          dataset:{control:target + value + id}, title:selected ? '点击撤销' : '只调整本机推荐',
          onclick:() => this.submit({target, id, value:selected ? null : value}),
        }, (selected ? '✓ ' : '') + labels[target][value]);
      }));
  }

  private evidence(item: Item, fromPerson: boolean, showFeedback: boolean) {
    const {insight, author, kind, title, url, signals} = item;
    const news = insight?.news;
    const byline = author ? author + '的' + kind : kind;
    const newsUrl = news && validateUrl(news.url);
    return h('section', {className:'zh-source'},
      original(url, fromPerson ? title : byline + ' ↗', 'zh-link'),
      h('div', {className:'zh-signals'}, line(fromPerson ? byline : '', ...signals)),
      insight?.claim && h('div', {}, scope[item.scope] + ' · ', insight.claim),
      insight?.evidence && h('div', {}, '依据 · ', insight.evidence),
      insight?.delta && h('div', {}, '新增 · ', insight.delta),
      insight?.comparedUrl && (insight.comparedUrl === url
        ? h('div', {className:'zh-signals'}, '与上次采集的正文对比')
        : original(insight.comparedUrl, '对照原文 ↗', 'zh-link')),
      !insight && item.scope !== 'title' && item.text && h('div', {}, '原文节选 · ', item.text),
      news && h('div', {className:'zh-news'}, '相关新闻 · ',
        link(newsUrl && /^https?:\/\//.test(newsUrl) ? newsUrl : '', news.title, 'zh-link'), ' ', news.reason),
      showFeedback && this.feedback('post', url, item.feedback, byline + '的反馈'));
  }

  private row(entry: Topic | Person) {
    const key = ('role' in entry ? 'person:' : 'topic:') + entry.id;
    const head = h('div', {className:'item-source'});
    const article = h('article', {className:'item zh-row', dataset:{row:key}}, head);
    const actions = h('div', {className:'zh-actions'});
    const first = entry.items[0];
    if ('role' in entry) {
      const author = entry.role === 'author';
      const status = entry.followed == null ? '关注状态未知' : entry.followed ? '已关注' : '未关注';
      head.append(h('span', {className:'wm-badge wm-badge--neutral'}, author ? '创作者' : '筛选者'), status);
      const profile = /^https:\/\/www\.zhihu\.com\/(?:people|org)\/[\w%.~-]+$/.test(entry.url) ? entry.url : '';
      article.append(link(profile, entry.name, 'item-title'), h('div', {className:'item-snippet'}, entry.reason));
      actions.append(this.feedback('person', entry.id, entry.feedback, entry.name + '的推荐偏好'));
    } else {
      const lead = first?.kind === '问题' ? entry.items.find(item => item.kind === '回答') ?? first : first;
      head.append(h('span', {className:'wm-badge wm-badge--neutral'}, entry.unusual ? '少见交集' : lead?.kind || entry.kind),
        h('bdi', {}, line(lead?.author || '', date(entry.updatedAt))));
      article.append(original(lead?.url || entry.url, entry.title), h('div', {className:'item-snippet'}, entry.reason));
      if (lead) {
        const note = lead.insight?.delta || lead.insight?.claim || (lead.scope !== 'title' ? lead.text : '');
        const prefix = lead.insight?.delta ? '新增' : lead.insight ? scope[lead.scope] : '节选';
        if (note && !entry.reason.includes(note)) article.append(h('div', {className:'zh-lead'}, prefix + ' · ', note));
      }
      if (entry.kind === '问题') {
        actions.append(this.feedback('topic', entry.id, entry.feedback, '问题偏好'));
      } else if (first) actions.append(this.feedback('post', first.url, first.feedback, '帖子反馈'));
    }

    const detail = h('div', {className:'zh-evidence'});
    const toggle = h('button', {type:'button', className:'zh-toggle', dataset:{control:'expand'}});
    const update = () => {
      const open = this.open.has(key);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? '收起依据' : '原文与依据';
      detail.hidden = !open;
      if (open && !detail.hasChildNodes()) {
        if ('kind' in entry && entry.kind === '问题') detail.append(original(entry.url, '查看整个问题 ↗', 'zh-link'));
        for (const item of entry.items) detail.append(this.evidence(item, 'role' in entry, 'role' in entry || entry.kind === '问题'));
      }
    };
    toggle.addEventListener('click', () => {
      if (this.open.has(key)) this.open.delete(key);
      else this.open.add(key);
      update();
    });
    update();
    actions.prepend(toggle);
    article.append(actions, detail);
    return article;
  }

  render(data: Discovery, tab: 'posts' | 'people') {
    const entries = data[tab];
    const state = data.analysisState === 'pending' ? '正在对比原文' :
      data.analysisState === 'unavailable' ? '原文分析暂不可用' : '';
    const authors = data.people.filter(person => person.role === 'author').length;
    const summary = tab === 'people'
      ? line('近 ' + data.historyDays + ' 天', authors + ' 位创作者', (data.people.length - authors) + ' 位筛选者')
      : line('近 ' + data.windowDays + ' 天活跃及追踪内容', data.activityCount + ' 条动态', data.postCount + ' 篇帖子', state);
    return h('div', {className:'zh-discovery'},
      h('div', {className:'item-time'}, summary),
      h('div', {className:'item-time'}, '反馈只影响本机推荐，再次点选可撤销。'),
      !entries.length && h('div', {className:'panel-empty'}, tab === 'posts' ? '还没有可推荐的帖子。' : '还在积累跨帖记录，暂时没有人物推荐。'),
      ...entries.map(entry => this.row(entry)));
  }
}
