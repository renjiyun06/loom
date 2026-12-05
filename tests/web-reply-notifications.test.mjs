import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import {LoginSessions} from '../src/web/login-sessions.mjs';
import {readReplyCompletions} from '../src/web/reply-completions.mjs';
import {createReplyPush, validPushSubscription} from '../src/web/reply-push.mjs';

test('all chats resume by receipt order; push resumes after restart and stops after logout', async t => {
  const root = mkdtempSync(path.join(tmpdir(),'loom-replies-'));
  const chats = ['main','cedar','daily'], dbs = {};
  const sessions = new LoginSessions(':memory:');
  t.after(() => {
    sessions.close();
    for (const db of Object.values(dbs)) db.close();
    rmSync(root,{recursive:true,force:true});
  });
  for (const chat of chats) {
    const dir = path.join(root,'state',chat === 'main' ? 'conversation' : 'chat-sessions/' + chat);
    mkdirSync(dir,{recursive:true});
    dbs[chat] = new DatabaseSync(path.join(dir,'conversation.sqlite'));
    dbs[chat].exec('CREATE TABLE replies(id TEXT PRIMARY KEY, data TEXT NOT NULL)');
  }
  function finish(chat,id,data={ok:true}) {
    dbs[chat].prepare('INSERT INTO replies VALUES(?,?)').run(id,JSON.stringify(data));
  }
  finish('main','historical');
  const first = readReplyCompletions(root,chats);
  assert.deepEqual(first.replies,[]);
  const origin = 'https://loom.example', token = sessions.issue(origin), sent = [];
  const sub = {endpoint:'https://fcm.googleapis.com/test', keys:{auth:'A'.repeat(22),p256dh:'B'.repeat(87)}};
  assert.equal(validPushSubscription(sub),true);
  assert.equal(validPushSubscription({...sub,endpoint:'https://localhost/test'}),false);
  const load = async () => ({generateVAPIDKeys:()=>({publicKey:'test',privateKey:'key'}),
    async sendNotification(device,body) { assert.deepEqual(device,sub); sent.push(JSON.parse(body)); }});
  let push = createReplyPush(sessions.db,root,chats,origin,load);
  push.subscribe(sub,token,origin);
  finish('cedar','one'); finish('daily','two'); finish('cedar','three',{ok:false});
  finish('main','cancel',{ok:false,cancelled:true});
  push.subscribe(sub,token,origin);
  await push.poll();
  assert.deepEqual(sent.map(x=>[x.chat,x.id,x.ok]),[['cedar','one',true],['cedar','three',false],['daily','two',true]]);
  const replay = readReplyCompletions(root,chats,first.cursors);
  assert.deepEqual(replay.replies.map(x=>x.id),sent.map(x=>x.id));
  push.close();
  push = createReplyPush(sessions.db,root,chats,origin,load);
  await push.poll();
  assert.equal(sent.length,3);
  finish('main','new'); await push.poll(); assert.equal(sent.at(-1).id,'new');
  sessions.revoke(token,origin);
  finish('daily','private'); await push.poll(); assert.equal(sent.length,4);
  push.close();
});
