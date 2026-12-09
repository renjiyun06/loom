import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {visibleChatIds} from '../src/web/business-chat-tabs.js';
import {LoginSessions} from '../src/web/login-sessions.mjs';
import {recentChats} from '../src/web/recent-chats.mjs';

test('the active chat occupies one slot even when quiet, and old or empty chats stay in the full list', () => {
  const now = Date.now(), week = 7 * 86400000;
  const ids = ['open','today','last-week','eight-days','new',...Array.from({length:25}, (_,i) => 'other'+i)];
  const times = new Map([['today',now],['last-week',now-week],['eight-days',now-week-1]]);
  assert.deepEqual(visibleChatIds(ids,times,'open',6,now), ['today','last-week','open']);
  assert.deepEqual(visibleChatIds(ids,times,'open',2,now), ['today','open']);
  assert.deepEqual(visibleChatIds(ids,times,'open',1,now), ['open']);
  assert.deepEqual(visibleChatIds(['open','new'],times,'open',2,now), ['open','new']);
  times.set('other4',now+1);
  assert.deepEqual(visibleChatIds(ids,times,'open',3,now+1), ['other4','today','open']);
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
  assert.deepEqual(read().sessions.map(x => x.id), ['done','working','main','new']);
  convo.exec(`INSERT INTO replies VALUES ('late','{"completedAt":"2026-12-09T10:00:00Z"}')`);
  convo.close();
  assert.equal(read().sessions[0].id,'main');
  prefs.db.prepare('INSERT INTO chat_visits VALUES (?,?,?)').run('owner','new',Date.parse('2026-12-10T00:00:00Z'));
  assert.deepEqual(read().sessions.map(x => x.id), ['new','main','done','working']);
});
