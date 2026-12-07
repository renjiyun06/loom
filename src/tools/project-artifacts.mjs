import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID, createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {root} from './paths.mjs';

const chunkSize = 512 * 1024;
export const artifactFile = base => path.join(base, 'state', 'project-artifacts', 'artifacts.sqlite');
const columns = 'id, project, artifactKey, title, version, entry, session, message, createdAt';
const types = new Map(Object.entries({
  html:'text/html', htm:'text/html', js:'text/javascript', mjs:'text/javascript', css:'text/css',
  json:'application/json', wasm:'application/wasm', txt:'text/plain', pdf:'application/pdf',
  svg:'image/svg+xml', png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp',
  gif:'image/gif', avif:'image/avif', ico:'image/x-icon', mp3:'audio/mpeg', wav:'audio/wav',
  ogg:'audio/ogg', m4a:'audio/mp4', mp4:'video/mp4', webm:'video/webm', vtt:'text/vtt',
  woff:'font/woff', woff2:'font/woff2', ttf:'font/ttf', otf:'font/otf', webmanifest:'application/manifest+json'
}));
export const artifactType = name => types.get(path.extname(name).slice(1).toLowerCase()) || 'application/octet-stream';
export function artifactKind(name) {
  const type = artifactType(name);
  if (type === 'text/html') return 'web';
  if (type === 'application/pdf') return 'pdf';
  if (type === 'text/plain') return 'text';
  return /^(image|audio|video)\//.exec(type)?.[1];
}
export function safeEntry(name) {
  return typeof name === 'string' && name.split('/').every(part => part && part !== '.' && part !== '..' &&
    !/[\\:\x00-\x1f]/.test(part));
}
function* files(source, name) {
  const stat = fs.lstatSync(source);
  if (stat.isFile()) { yield [source,name]; return; }
  if (!stat.isDirectory()) throw new Error('制品包含链接或特殊文件：' + source);
  for (const child of fs.readdirSync(source).sort()) {
    const relative = name ? name + '/' + child : child;
    if (!safeEntry(relative)) throw new Error('制品文件名无效：' + relative);
    yield* files(path.join(source,child),relative);
  }
}
function copyFile(db, insertChunk, id, source, name) {
  const fd = fs.openSync(source,'r'), digest = createHash('sha256');
  const buffer = Buffer.allocUnsafe(chunkSize);
  let size = 0, number = 0;
  try {
    for (;;) {
      let length = 0;
      while (length < buffer.length) {
        const count = fs.readSync(fd,buffer,length,buffer.length-length,null);
        if (!count) break;
        length += count;
      }
      if (!length) break;
      const bytes = buffer.subarray(0,length);
      insertChunk.run(id,name,number++,bytes);
      digest.update(bytes);
      size += length;
    }
  } finally { fs.closeSync(fd); }
  db.prepare('INSERT INTO files VALUES (?,?,?,?)').run(id,name,size,digest.digest('hex'));
}
export function publishArtifact(database, spec) {
  const {project, key, title, session, message, source} = spec;
  for (const value of [project,key,title,session,message,source]) {
    if (typeof value !== 'string' || !value.trim()) throw new Error('交付缺少项目、制品标识、标题、来源消息或文件。');
  }
  const stat = fs.lstatSync(source);
  const entry = spec.entry ?? (stat.isFile() ? path.basename(source) : 'index.html');
  if (!safeEntry(entry) || !artifactKind(entry)) throw new Error('请指定可预览的制品入口文件。');
  if (stat.isFile() && entry !== path.basename(source)) throw new Error('单文件制品的入口应为文件本名。');
  fs.mkdirSync(path.dirname(database),{recursive:true});
  const relative = path.relative(fs.realpathSync(source),fs.realpathSync(path.dirname(database)));
  if (stat.isDirectory() && (relative === '' || (!relative.startsWith('..'+path.sep) && relative !== '..' && !path.isAbsolute(relative)))) {
    throw new Error('请选择构建输出目录，不能包含制品数据库。');
  }
  const db = new DatabaseSync(database);
  try {
    db.exec('PRAGMA busy_timeout=30000; PRAGMA journal_mode=WAL; BEGIN IMMEDIATE');
    db.exec('CREATE TABLE IF NOT EXISTS revisions (id TEXT PRIMARY KEY, project TEXT NOT NULL, artifactKey TEXT NOT NULL, '+
      'title TEXT NOT NULL, version INTEGER NOT NULL, entry TEXT NOT NULL, session TEXT NOT NULL, message TEXT NOT NULL, '+
      'createdAt TEXT NOT NULL, UNIQUE(project,artifactKey,version), UNIQUE(project,artifactKey,session,message)); '+
      'CREATE INDEX IF NOT EXISTS revision_message ON revisions(session,message); '+
      'CREATE TABLE IF NOT EXISTS files (revision TEXT, name TEXT, size INTEGER, hash TEXT, PRIMARY KEY(revision,name)) WITHOUT ROWID; '+
      'CREATE TABLE IF NOT EXISTS chunks (revision TEXT, name TEXT, number INTEGER, bytes BLOB, PRIMARY KEY(revision,name,number)) WITHOUT ROWID;');
    const id = randomUUID();
    const insert = db.prepare('INSERT INTO chunks VALUES (?,?,?,?)');
    for (const [file,name] of files(source,stat.isFile() ? entry : '')) copyFile(db,insert,id,file,name);
    if (!db.prepare('SELECT 1 FROM files WHERE revision=? AND name=?').get(id,entry)) throw new Error('入口文件不存在：' + entry);
    const previous = db.prepare('SELECT * FROM revisions WHERE project=? AND artifactKey=? AND session=? AND message=?')
      .get(project,key,session,message);
    if (previous) {
      const hashes = rev => db.prepare('SELECT name,hash FROM files WHERE revision=? ORDER BY name').all(rev);
      if (previous.entry !== entry || previous.title !== title || JSON.stringify(hashes(id)) !== JSON.stringify(hashes(previous.id))) {
        throw new Error('同一消息已交付这个制品的其他内容；请从新一轮消息交付新版本。');
      }
      db.exec('ROLLBACK');
      return previous;
    }
    const {version} = db.prepare('SELECT coalesce(max(version),0)+1 AS version FROM revisions WHERE project=? AND artifactKey=?').get(project,key);
    db.prepare('INSERT INTO revisions VALUES (?,?,?,?,?,?,?,?,?)').run(id,project,key,title,version,entry,session,message,new Date().toISOString());
    const revision = db.prepare('SELECT * FROM revisions WHERE id=?').get(id);
    db.exec('COMMIT');
    return revision;
  } finally { db.close(); }
}

// Opening per read also admits the first delivery after a web process has started.
export function readArtifacts(database, fallback, operation) {
  if (!fs.existsSync(database)) return fallback;
  const db = new DatabaseSync(database,{readOnly:true});
  try {
    db.exec('PRAGMA busy_timeout=5000');
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='revisions'").get()) return fallback;
    return operation(db);
  } finally { db.close(); }
}
export function projectArtifacts(database, project) {
  return readArtifacts(database,[],db=>db.prepare('SELECT '+columns+' FROM revisions AS r WHERE project=? AND version='+
    '(SELECT MAX(version) FROM revisions WHERE project=r.project AND artifactKey=r.artifactKey) ORDER BY createdAt DESC').all(project));
}
export function sessionArtifacts(database, session, chatSessions) {
  return readArtifacts(database, {sessions:chatSessions, artifacts:[]}, db => {
    const owners = db.prepare('SELECT DISTINCT session FROM revisions ORDER BY session').all();
    const artifacts = db.prepare(`SELECT ${columns} FROM (
      SELECT *, row_number() OVER (PARTITION BY project, artifactKey ORDER BY version DESC) AS rank
      FROM revisions WHERE session=?
    ) WHERE rank=1 ORDER BY createdAt DESC, project, artifactKey`).all(session);
    return {sessions:[...new Set([...chatSessions, ...owners.map(row => row.session)])], artifacts};
  });
}
export function artifactCounts(database) {
  return readArtifacts(database,new Map(),db=>new Map(db.prepare('SELECT project, count(DISTINCT artifactKey) AS n FROM revisions GROUP BY project').all().map(r=>[r.project,r.n])));
}
export function withReplyArtifacts(database, session, state) {
  if (!state?.messages) return state;
  const lists = ['messages','olderActiveMessages','olderSuspendedMessages','olderLatestReplyMessages','olderProgressMessages'].filter(k=>Array.isArray(state[k]));
  const ids = [...new Set(lists.flatMap(k=>state[k].filter(m=>m.role==='assistant').map(m=>m.id.replace(/-assistant$/,''))))];
  if (!ids.length) return state;
  const rows = readArtifacts(database,[],db=>db.prepare('SELECT '+columns+' FROM revisions WHERE session=? AND message IN ('+
    ids.map(()=>'?').join(',')+') ORDER BY createdAt').all(session,...ids));
  if (!rows.length) return state;
  const replies = Map.groupBy(rows,r=>r.message+'-assistant');
  return {...state,...Object.fromEntries(lists.map(k=>[k,state[k].map(m=>replies.has(m.id)?{...m,artifacts:replies.get(m.id)}:m)]))};
}
export function findRevision(database,id) {
  return readArtifacts(database,null,db=>db.prepare('SELECT '+columns+' FROM revisions WHERE id=?').get(id));
}
export async function* artifactBytes(database,id,name,start,end) {
  const db = new DatabaseSync(database,{readOnly:true});
  try {
    const query = db.prepare('SELECT bytes FROM chunks WHERE revision=? AND name=? AND number=?');
    for (let number=Math.floor(start/chunkSize); number<=Math.floor(end/chunkSize); ++number) {
      const offset = number*chunkSize;
      const {bytes} = query.get(id,name,number);
      yield bytes.subarray(Math.max(0,start-offset),end-offset+1);
    }
  } finally { db.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const spec = JSON.parse(fs.readFileSync(0,'utf8'));
    const database = artifactFile(root);
    const result = spec.operation === 'list' ? projectArtifacts(database,spec.project) : publishArtifact(database,spec);
    console.log(JSON.stringify(result));
  } catch (error) { console.error(error.message); process.exitCode=1; }
}
