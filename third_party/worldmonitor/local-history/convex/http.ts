import { httpRouter } from 'convex/server';
import upstream from '../../convex/http';
import { exchange } from './layout';

const http = httpRouter();
http.route({path: '/loom/layout', method: 'GET', handler: exchange});
http.route({path: '/loom/layout', method: 'POST', handler: exchange});
for (const path of ['/relay/intel-history', '/api/internal-intel-timeline', '/api/internal-intel-search']) {
  const route = upstream.lookup(path, 'POST');
  if (!route) throw new Error('Missing upstream history route: ' + path);
  http.route({ path, method: 'POST', handler: route[0] });
}
export default http;
