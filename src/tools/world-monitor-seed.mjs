import {Worker} from 'node:worker_threads';

// Upstream seeders call process.exit() after flushing their records. On Windows
// that can abort libuv while fetch is closing handles. Exit only the worker and
// let its dedicated Node process drain normally, preserving the seeder's code.
const seeder = new Worker(process.argv[2]);
seeder.once('exit', code => { process.exitCode = code; });
