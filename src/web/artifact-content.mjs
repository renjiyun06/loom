import crypto from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {artifactBytes, artifactKind, artifactType, findRevision, readArtifacts, safeEntry} from '../tools/project-artifacts.mjs';

// A frame needs its own read capability: module imports and media range requests cannot
// attach the application's bearer token. Each grant covers one immutable revision.
export function createPreviewGrants(loginSessions) {
  const grants = new Map();
  const secret = crypto.randomBytes(32);
  function issue(id, session, origin, value) {
    for (const [key,grant] of grants) if (grant.expires <= Date.now()) grants.delete(key);
    const ticket = crypto.createHmac('sha256',secret).update(JSON.stringify([origin,session.token,id])).digest('base64url');
    grants.set(ticket,{value,origin,token:session.token,expires:session.expires});
    return ticket;
  }
  function read(ticket, origin) {
    const grant = grants.get(ticket);
    if (grant && grant.origin === origin && grant.expires > Date.now() && loginSessions.expiry(grant.token,origin)) return grant.value;
  }
  function revoke(token) {
    for (const [key,grant] of grants) if (grant.token === token) grants.delete(key);
  }
  return {issue,read,revoke};
}

export function createArtifactPreview(database, loginSessions) {
  const grants = createPreviewGrants(loginSessions);
  function open(id, session, origin) {
    const row = findRevision(database,id);
    if (!row) return null;
    const ticket = grants.issue(id,session,origin,id);
    return {...row,kind:artifactKind(row.entry),url:'/artifact-content/'+ticket+'/'+row.entry.split('/').map(encodeURIComponent).join('/')};
  }
  async function serve(request,response,url) {
    const [, ,ticket,...parts] = url.pathname.split('/');
    const id = grants.read(ticket,url.origin);
    if (!id) {
      response.writeHead(403).end(); return;
    }
    let name;
    try { name = parts.map(decodeURIComponent).join('/'); } catch { response.writeHead(400).end(); return; }
    if (!safeEntry(name)) { response.writeHead(404).end(); return; }
    const file = readArtifacts(database,null,db=>db.prepare('SELECT size FROM files WHERE revision=? AND name=?').get(id,name));
    if (!file) { response.writeHead(404).end(); return; }
    const scope = url.origin+'/artifact-content/'+ticket+'/';
    const mime = artifactType(name);
    // PDF uses the browser's native reader. Only a PDF response gets that exception.
    const sandbox = mime === 'application/pdf' ? '' : 'sandbox allow-scripts; ';
    response.setHeader('Content-Security-Policy',sandbox+"default-src 'none'; script-src 'unsafe-inline' "+scope+
      "; style-src 'unsafe-inline' "+scope+"; img-src data: blob: "+scope+"; media-src blob: "+scope+
      "; font-src data: "+scope+"; connect-src "+scope+"; base-uri "+scope+"; form-action 'none'; frame-ancestors "+url.origin);
    response.setHeader('Permissions-Policy','microphone=(), camera=(), geolocation=()');
    response.setHeader('Access-Control-Allow-Origin','*');
    response.setHeader('Cross-Origin-Resource-Policy','cross-origin');
    response.setHeader('Content-Type',mime);
    response.setHeader('Accept-Ranges','bytes');
    const range = request.headers.range;
    let start = 0, end = file.size-1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match?.[1]) {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end,Number(match[2]));
      } else if (match?.[2]) start = Math.max(0,file.size-Number(match[2]));
      if (!match || (!match[1] && !match[2]) || start > end) {
        response.writeHead(416,{'Content-Range':'bytes */'+file.size}).end(); return;
      }
      response.setHeader('Content-Range','bytes '+start+'-'+end+'/'+file.size);
    }
    response.writeHead(range?206:200,{'Content-Length':end-start+1});
    if (request.method==='HEAD' || !file.size) { response.end(); return; }
    await pipeline(Readable.from(artifactBytes(database,id,name,start,end)),response);
  }
  return {open,serve,revoke:grants.revoke};
}
