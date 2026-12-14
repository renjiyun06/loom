import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {createRecentChatOrder, visibleChatIds} from '../src/web/business-chat-tabs.js';
import {LoginSessions} from '../src/web/login-sessions.mjs';
import {recentChats} from '../src/web/recent-chats.mjs';

test('the Business strip keeps six slots even with an old server preference', async t => {
  const ids = ['main','a','b','c','d','e','f'];
  const now = Date.now();
  const sessions = ids.map((id,i) => ({id, at:now-i, activityAt:now-i}));
  let current = 'main', visible;
  const ranking = createRecentChatOrder({
    ids: () => ids, current: () => current, recent: async () => ({sessions, limit:1}),
    render: order => { visible = order; },
  });
  t.after(() => ranking.pause());
  await ranking.refresh();
  assert.deepEqual(visible, ['main','a','b','c','d','e']);
  current = 'f';
  ranking.sync();
  assert.deepEqual(visible, ['main','a','b','c','d','f']);
});

test('the full Chat rail ignores visits past slot six but promotes new activity', async t => {
  const ids = ['main','a','b','c','d','e','empty','quiet'];
  const now = Date.now();
  const sessions = ids.map((id,i) => {
    const activityAt = id === 'empty' ? 0 : id === 'quiet' ? now - 8 * 86400000 : now - i * 1000;
    return {id, at:activityAt, activityAt};
  });
  let current = 'main', visible;
  const ranking = createRecentChatOrder({
    tabs: {matches:() => false, querySelector:() => null}, limit:Infinity,
    ids:() => ids, current:() => current, recent:async () => ({sessions, limit:6}),
    render:order => { visible = order; },
  });
  t.after(() => ranking.pause());
  const original = ['main','a','b','c','d','e','quiet','empty'];
  await ranking.refresh();
  assert.deepEqual(visible, original);
  for (const id of ['quiet','empty','e']) {
    current = id;
    ranking.sync();
    assert.deepEqual(visible, original);
    const i = ids.indexOf(id);
    sessions[i] = {...sessions[i], at:now+1};
    await ranking.refresh();
    assert.deepEqual(visible, original);
  }
  sessions[7] = {id:'quiet', at:now+2, activityAt:now+2};
  await ranking.refresh();
  assert.deepEqual(visible, ['quiet','main','a','b','c','e','d','empty']);
});

test('the active chat occupies one slot even when quiet, and old or empty chats stay in the full list', () => {
  const now = Date.now(), week = 7 * 86400000;
  const ids = ['open','today','last-week','eight-days','new',...Array.from({length:25}, (_,i) => 'other'+i)];
  const rows = new Map([['today',now],['last-week',now-week],['eight-days',now-week-1]]
    .map(([id,at]) => [id,{at,activityAt:at}]));
  const visible = (ids,limit) => visibleChatIds(ids,rows,'open',limit,[],rows,now);
  assert.deepEqual(visible(ids,6), ['today','last-week','open']);
  assert.deepEqual(visible(ids,2), ['today','open']);
  assert.deepEqual(visible(ids,1), ['open']);
  assert.deepEqual(visible(['open','new'],2), ['open','new']);
  rows.set('other4',{at:now+1,activityAt:now+1});
  assert.deepEqual(visible(ids,3), ['other4','today','open']);
});

test('selection holds its slot, visits leave neighbors still and fresh work can enter from overflow', () => {
  const now = Date.now(), ids = ['main','cedar','daily','alder','quiet'];
  let rows = new Map(ids.map((id,i) => [id,{at:now-i,activityAt:now-i}]));
  let order = visibleChatIds(ids,rows,'main',4);
  const update = (current, changes = [], limit = 4) => {
    const next = new Map([...rows, ...changes]);
    order = visibleChatIds(ids,next,current,limit,order,rows);
    rows = next;
    return order;
  };
  assert.deepEqual(update('daily',[['daily',{at:now+10,activityAt:now-2}]]), ['main','cedar','daily','alder']);
  assert.deepEqual(update('daily',[['quiet',{at:now+20,activityAt:now+20}]]), ['quiet','main','daily','cedar']);
  assert.deepEqual(update('daily',[['daily',{at:now+30,activityAt:now+30}]]), ['quiet','main','daily','cedar']);
  assert.deepEqual(update('cedar'), ['quiet','main','daily','cedar']);
  assert.deepEqual(update('alder'), ['quiet','main','daily','alder']);
  assert.deepEqual(update('alder',[],2), ['quiet','alder']);
  assert.deepEqual(update('alder',[],1), ['alder']);
});

test('recent activity uses durable opens, messages, replies and task starts and completions', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'loom-recent-'));
  t.after(() => rmSync(root, {recursive:true,force:true}));
  const prefs = new LoginSessions(':memory:');
  t.after(() => prefs.close());
  const overview = path.join(root,'tasks.sqlite'), task = new DatabaseSync(overview);
  task.exec(`CREATE TABLE loom_sessions(id,client_key); CREATE TABLE calls(request_id,request_json,result_json);
    CREATE TABLE loom_activities(call_id,item_id,data);
    INSERT INTO loom_sessions VALUES ('working','client1'),('done','client2');
    INSERT INTO calls VALUES ('a','{"clientKey":"client1","action":"ask"}',null),
      ('b','{"clientKey":"client2","action":"ask"}','{"completedAt":"2026-12-09T09:00:00Z"}');
    INSERT INTO loom_activities VALUES ('a','web-call-request','{"at":"2026-12-09T08:00:00Z"}');`);
  task.close();
  const dir = path.join(root,'state','conversation');
  mkdirSync(dir,{recursive:true});
  const convo = new DatabaseSync(path.join(dir,'conversation.sqlite'));
  convo.exec(`CREATE TABLE messages(sequence INTEGER,data); CREATE TABLE replies(id,data);
    INSERT INTO messages VALUES (1,'{"createdAt":"2026-12-09T07:00:00Z"}');`);
  const ids = ['main','working','done','new'];
  const read = () => recentChats(root,overview,ids,prefs.db,'owner');
  prefs.db.exec("CREATE TABLE chat_tab_preferences (username TEXT PRIMARY KEY, tab_limit INTEGER NOT NULL); INSERT INTO chat_tab_preferences VALUES ('owner',1)");
  assert.equal(read().limit,6);
  assert.deepEqual(read().sessions.map(x => x.id), ['done','working','main','new']);
  convo.exec(`INSERT INTO replies VALUES ('late','{"completedAt":"2026-12-09T10:00:00Z"}')`);
  convo.close();
  assert.equal(read().sessions[0].id,'main');
  prefs.db.prepare('INSERT INTO chat_visits VALUES (?,?,?)').run('owner','new',Date.parse('2026-12-10T00:00:00Z'));
  assert.deepEqual(read().sessions.map(x => x.id), ['new','main','done','working']);
  assert.equal(read().sessions[0].activityAt,0);
  assert.equal(read().sessions[1].activityAt,Date.parse('2026-12-09T10:00:00Z'));
});
