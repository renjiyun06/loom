// Restore the edition before importing main: variant.ts resolves it at module evaluation.
import { startLayoutSync } from './bootstrap/loom-layout';
void startLayoutSync().finally(() => import('./main'));
