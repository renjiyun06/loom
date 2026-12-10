import { httpRouter } from 'convex/server';
import upstream from '../../convex/http';

const http = httpRouter();
for (const path of ['/relay/intel-history', '/api/internal-intel-timeline', '/api/internal-intel-search']) {
  const route = upstream.lookup(path, 'POST');
  if (!route) throw new Error('Missing upstream history route: ' + path);
  http.route({ path, method: 'POST', handler: route[0] });
}
export default http;
