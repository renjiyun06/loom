// Restore the edition before importing main: variant.ts resolves it at module evaluation.
import { startLayoutSync } from './bootstrap/loom-layout';
document.documentElement.dataset.loomDashboard = '1';
void startLayoutSync().finally(() => import('./main'));
