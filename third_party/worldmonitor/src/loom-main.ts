// Restore the edition before importing main: variant.ts resolves it at module evaluation.
import { startLayoutSync } from './bootstrap/loom-layout';
document.documentElement.dataset.loomDashboard = '1';
// Forward the workspace shortcut when the embedded dashboard owns keyboard focus.
if (window.parent !== window) {
  let workspaceOrigin = '';
  window.addEventListener('message', (event) => {
    if (event.source === window.parent && event.origin !== 'null' && event.data?.type === 'loom:enable-main-chat-shortcut') {
      workspaceOrigin = event.origin;
    }
  });
  window.addEventListener('keydown', (event) => {
    if (!workspaceOrigin || event.code !== 'KeyJ' || !event.altKey || event.shiftKey || event.ctrlKey || event.metaKey ||
        event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) window.parent.postMessage({type:'loom:main-chat-toggle'}, workspaceOrigin);
  }, true);
}
void startLayoutSync().finally(() => import('./main'));
