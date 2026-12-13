// List names in bulk. GT's Windows directory iterator also stats each entry
// and shares its directory lock with snapshots and the Web mailbox.
import {readdirSync} from 'node:fs';
import {join} from 'node:path';

const dir=process.argv[2];
const requests=readdirSync(join(dir,'codex-requests'));
const receipts=new Set(readdirSync(join(dir,'codex-responses')));
const pending=requests.filter(name=>name.endsWith('.json') && !receipts.has(name)).sort();
process.stdout.write(JSON.stringify({
  pending,
  ...(process.argv[3]==='recover' && {receipts:[...receipts]}),
}));
