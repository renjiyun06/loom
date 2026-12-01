import {fileURLToPath} from 'node:url';
import {openEnvironment} from '../runtime/open-desktop.mjs';
export {openEnvironment};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await openEnvironment())); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
