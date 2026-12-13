import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initTestI18n } from './helpers/i18n.mts';

const fetchLocal = vi.hoisted(() => vi.fn());
vi.mock('@/bootstrap/loom-layout', () => ({ fetchLocal }));
const { ZhihuFollowPanel } = await import('@/components/ZhihuFollowPanel');

const question = 'https://www.zhihu.com/question/1';
const answer = question + '/answer/2';
const source = {
  url:answer, title:'为什么不能量产？', kind:'回答', author:'作者乙', signals:['甲关注了问题', '丁赞同了这篇回答'],
  scope:'excerpt', text:'短节选', feedback:null,
  insight:{claim:'作者认为成本过高', evidence:'量产数据', delta:'补充了单位成本', comparedUrl:question+'/answer/3',
    news:{url:'https://example.com/report', title:'厂商公告', reason:'公布量产时间'}},
};
const entry = {
  id:'topic:1', url:question, title:source.title, kind:'问题', reason:'2 人参与，涉及 1 篇回答 · 补充了单位成本', updatedAt:Date.now(),
  peopleCount:2, postCount:2, feedback:null, unusual:true, items:[source],
};
function snapshot() {
  return structuredClone({
    state:'ready', collecting:false, lastSuccess:Date.now(), originals:[source],
    activity:[{...source, actor:'原动态甲', action:'关注了问题', observed:Date.now()}],
    brief:{at:Date.now(),items:[{url:answer,title:source.title,note:'简报摘要'}]},
    discovery:{activityCount:34, postCount:24, windowDays:7, historyDays:30, analysisState:'pending', posts:[entry],
      people:[{...entry, role:'author', id:'author:12', days:3, name:'作者乙', url:'https://www.zhihu.com/people/author-12', followed:null},
        {...entry, role:'curator', id:'curator:1', days:5, name:'读者甲', url:'https://www.zhihu.com/people/curator-1', followed:true}]},
  });
}

let data: ReturnType<typeof snapshot>;
let panel: InstanceType<typeof ZhihuFollowPanel>;
let root: HTMLElement;

async function mount(id: 'zhihu-follow'|'zhihu-self' = 'zhihu-follow') {
  panel = new ZhihuFollowPanel(id);
  root = panel.getElement();
  document.body.appendChild(root);
  await panel.fetchData();
}
const get = (selector:string) => root.querySelector<HTMLElement>(selector)!;
const click = (label:string) => [...root.querySelectorAll('button')].find(b => b.textContent === label)!.click();

beforeAll(async () => { await initTestI18n(); });
beforeEach(() => {
  data = snapshot();
  fetchLocal.mockReset().mockImplementation(async (_url:string, init:RequestInit) => {
    if (init.body) {
      const {target,value} = JSON.parse(String(init.body));
      const topic = data.discovery.posts[0]!;
      const entity = target === 'topic' ? topic : target === 'person' ? data.discovery.people[0]! : topic.items[0]!;
      entity.feedback = value;
    }
    return Response.json(data);
  });
});
afterEach(() => {
  panel.destroy();
  document.body.replaceChildren();
});

describe('Loom Zhihu following', () => {
  it('shows separate interaction evidence, answer links, changes and news, keeping the open row across a refresh', async () => {
    await mount();
    expect(get('.panel-tab.active').textContent).toBe('值得看的帖子');
    expect(get('.item-title').getAttribute('href')).toBe(answer);
    expect(root.textContent).toContain('2 人参与');
    expect(root.textContent).toContain('补充了单位成本');
    click('原文与依据');
    const evidence = get('.zh-evidence');
    expect(evidence.textContent).toContain('甲关注了问题 · 丁赞同了这篇回答');
    expect(evidence.textContent).toContain('据节选');
    expect(evidence.textContent).toContain('量产数据');
    expect([...evidence.querySelectorAll('a')].map(a => a.href)).toEqual([question,answer,question+'/answer/3','https://example.com/report']);
    data.discovery.analysisState = 'ready';
    data.discovery.posts[0]!.items[0]!.insight.comparedUrl = answer;
    await panel.fetchData();
    expect(get('.zh-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(root.textContent).toContain('与上次采集的正文对比');
    expect(root.textContent).not.toContain('对照原文');
    expect(root.textContent).not.toContain('正在对比原文');
    click('值得留意的人');
    expect(root.textContent).toContain('近 30 天');
    expect(root.textContent).toContain('关注状态未知');
    expect(root.textContent).toContain('筛选者');
    expect(root.textContent).toContain('已关注');
    get('.panel-summarize-btn').click();
    expect(root.textContent).toContain('简报摘要');
    get('.panel-summary-close').click();
    expect(get('.panel-tab.active').textContent).toBe('值得留意的人');
    click('动态');
    expect(root.textContent).toContain('原动态甲');
  });

  it('sends narrow local feedback and lets the same control revoke it', async () => {
    await mount();
    click('原文与依据');
    const vote = async (label:string, target:string, id:string, value:string|null) => {
      click(label);
      await vi.waitFor(() => {
        const selected = [...root.querySelectorAll('.panel-filter[aria-pressed="true"]')].map(b => b.textContent);
        if (value) expect(selected).toContain('✓ ' + label);
        else expect(selected).not.toContain(label);
      });
      const [url, init] = fetchLocal.mock.lastCall!;
      expect(url).toBe('/api/loom-zhihu-follow/feedback');
      expect(init.method).toBe('POST');
      expect(init.headers['X-Loom-Follow']).toBe('1');
      expect(JSON.parse(init.body)).toEqual({target,id,value});
    };
    await vote('追这个问题','topic','topic:1','useful');
    await vote('有用','post',answer,'useful');
    await vote('✓ 有用','post',answer,null);
    click('值得留意的人');
    await vote('少看此人','person','author:12','less');
    await vote('✓ 少看此人','person','author:12',null);
  });

  it('keeps confirmed recommendations on a failed write and ignores an older poll after retry', async () => {
    await mount();
    fetchLocal.mockResolvedValueOnce(new Response(null, {status:503}));
    click('追这个问题');
    expect(get('.panel-filter').getAttribute('aria-disabled')).toBe('true');
    await vi.waitFor(() => expect(root.textContent).toContain('反馈未确认'));
    expect(get('.panel-filter').getAttribute('aria-pressed')).toBe('false');
    let finish!: (response:Response) => void;
    const stale = Response.json(data);
    fetchLocal.mockReturnValueOnce(new Promise<Response>(resolve => {finish = resolve;}));
    const poll = panel.fetchData();
    click('追这个问题');
    await vi.waitFor(() => expect(get('.panel-filter').getAttribute('aria-pressed')).toBe('true'));
    finish(stale);
    await poll;
    expect(get('.panel-filter').getAttribute('aria-pressed')).toBe('true');
    expect(root.textContent).not.toContain('反馈未确认');
  });

  it('rejects unsafe links and leaves personal activity outside discovery', async () => {
    data.discovery.posts[0]!.items[0]!.insight.news.url = 'javascript:alert(1)';
    data.discovery.people[0]!.url = 'https://www.zhihu.com.example.net/people/fake';
    await mount();
    click('原文与依据');
    expect(get('.zh-news a')).toBeNull();
    click('值得留意的人');
    expect(get('.item-title').tagName).toBe('SPAN');
    panel.destroy();
    document.body.replaceChildren();
    await mount('zhihu-self');
    expect(get('.panel-tabs')).toBeNull();
    expect(root.textContent).toContain('原动态甲');
  });
});
