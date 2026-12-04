import http from 'node:http';
import net from 'node:net';
import {lookup} from 'node:dns/promises';

// Chrome is on the Loom host. Only route public web destinations; resolve and pin
// the address before connecting, including HTTPS tunnels, redirects and subresources.
const special = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3]
])
  special.addSubnet(address, prefix, 'ipv4');
const globalV6 = new net.BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16]
])
  special.addSubnet(address, prefix, 'ipv6');

export function publicAddress(address) {
  if (net.isIPv4(address)) return !special.check(address, 'ipv4');
  return net.isIPv6(address) && globalV6.check(address, 'ipv6') && !special.check(address, 'ipv6');
}
async function destination(url) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || ![80, 443].includes(port))
    throw Error();
  const addresses = await lookup(host, {all: true, order: 'ipv4first'});
  if (!addresses.length || !addresses.every((item) => publicAddress(item.address))) throw Error();
  return {host: addresses[0].address, port};
}
export async function openBrowserNetwork() {
  const sockets = new Set();
  const server = http.createServer(async (req, res) => {
    let upstream;
    try {
      const url = new URL(req.url);
      if (url.protocol !== 'http:') throw Error();
      const target = await destination(url);
      if (res.destroyed) return;
      const headers = {...req.headers, host: url.host};
      delete headers['proxy-authorization'];
      delete headers['proxy-connection'];
      upstream = http.request({...target, method: req.method, path: url.pathname + url.search, headers}, (reply) => {
        res.writeHead(reply.statusCode, reply.headers);
        reply.pipe(res);
      });
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      res.on('close', () => upstream.destroy());
      req.pipe(upstream);
    } catch {
      if (!res.destroyed) res.writeHead(403).end();
    }
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('connect', async (req, client, head) => {
    client.on('error', () => client.destroy());
    try {
      const target = await destination(new URL('https://' + req.url));
      if (client.destroyed) return;
      const remote = net.connect(target);
      client.on('close', () => remote.destroy());
      remote.on('error', () => client.destroy());
      remote.on('close', () => client.destroy());
      remote.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) remote.write(head);
        client.pipe(remote).pipe(client);
      });
    } catch {
      client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    close() {
      server.close();
      for (const s of sockets) s.destroy();
    }
  };
}
