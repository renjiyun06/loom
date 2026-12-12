import path from 'node:path';
import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import MarkdownIt from 'markdown-it';
import mammoth from 'mammoth';
import {artifactKind, artifactType, safeEntry} from '../tools/project-artifacts.mjs';
import {createPreviewGrants} from './artifact-content.mjs';

const markdown = new MarkdownIt();
const scrollbars = await fs.readFile(new URL('./scrollbars.css', import.meta.url), 'utf8');
const converted = new Set(['.md', '.markdown', '.docx']);

function relativeName(directory, file) {
  return path.relative(directory, file).split(path.sep).join('/');
}

export function createDescriptionPreview(loginSessions) {
  const grants = createPreviewGrants(loginSessions);
  async function open(reference, key, session, origin) {
    const file = await fs.realpath(reference.file);
    const directory = reference.directory ? await fs.realpath(reference.directory) : null;
    const entry = directory ? relativeName(directory,file) : path.basename(file);
    if (!safeEntry(entry) || !((await fs.stat(file)).isFile())) throw new Error('资料说明入口不可用');
    const ticket = grants.issue(key,session,origin,{directory,file,entry});
    return {name:path.basename(file), previewable:converted.has(path.extname(file).toLowerCase()) || Boolean(artifactKind(file)),
      url:'/material-description/'+ticket+'/'+entry.split('/').map(encodeURIComponent).join('/')};
  }
  async function serve(request,response,url) {
    const [, ,ticket,...parts] = url.pathname.split('/');
    const grant = grants.read(ticket,url.origin);
    if (!grant) { response.writeHead(403).end(); return; }
    let name;
    try { name = parts.map(decodeURIComponent).join('/'); } catch { response.writeHead(400).end(); return; }
    if (!safeEntry(name) || (!grant.directory && name !== grant.entry)) { response.writeHead(404).end(); return; }
    const file = await fs.realpath(grant.directory ? path.join(grant.directory,name) : grant.file).catch(() => null);
    if (!file || (grant.directory ? !safeEntry(relativeName(grant.directory,file)) : file !== grant.file) ||
        !(await fs.stat(file)).isFile()) { response.writeHead(404).end(); return; }
    const extension = path.extname(file).toLowerCase(), type = artifactType(file);
    const download = url.searchParams.has('download') || (!converted.has(extension) && !artifactKind(file));
    const scope = url.origin+'/material-description/'+ticket+'/';
    // The sandboxed reader has an opaque origin. Its images still require the same scoped ticket.
    response.setHeader('Cross-Origin-Resource-Policy','cross-origin');
    response.setHeader('Content-Security-Policy',(type === 'application/pdf' ? '' : 'sandbox allow-downloads; ')+
      "default-src 'none'; style-src 'unsafe-inline' "+scope+"; img-src data: "+scope+"; media-src "+scope+
      "; base-uri 'none'; form-action 'none'; frame-ancestors "+url.origin);
    if (download) {
      response.setHeader('Content-Disposition',"attachment; filename*=UTF-8''"+encodeURIComponent(path.basename(file)).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16)));
    } else if (converted.has(extension)) {
      response.setHeader('Content-Type','text/html; charset=utf-8');
      if (request.method === 'HEAD') { response.end(); return; }
      try {
        const html = extension === '.docx' ? (await mammoth.convertToHtml({path:file},{externalFileAccess:false})).value :
          markdown.render(await fs.readFile(file,'utf8'));
        response.end('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'+
          '<style>'+scrollbars+'\nbody{font:1rem/1.6 system-ui,sans-serif;margin:1em;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{overflow:auto}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.25em}</style><body>'+html+'</body></html>');
      } catch { response.writeHead(422).end('无法预览这份资料说明，可下载原文件查看。'); }
      return;
    }
    response.setHeader('Content-Type',download ? 'application/octet-stream' : type+(type.startsWith('text/') ? '; charset=utf-8' : ''));
    if (request.method === 'HEAD') { response.end(); return; }
    await pipeline(createReadStream(file),response);
  }
  return {open,serve,revoke:grants.revoke};
}
