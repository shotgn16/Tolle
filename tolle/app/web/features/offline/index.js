// Offline library: keep Bible text, commentaries and dictionaries for use without a connection.
import { homeCard, render, renderItem, renderPack } from './views.js';

export default {
  id: 'offline',
  local: () => import('./local.js'),   // used when the app runs on its own (no server)
  nav: [{ route: 'offline', href: '#/offline', icon: 'download', label: 'Offline library', group: null, order: 4 }],
  routes: [
    [/^\/offline$/, 'offline', (view, m, q) => render(view, q)],
    [/^\/offline\/pack\/(\d+)$/, 'offline', (view, m, q) => renderPack(view, +m[1], q)],
    [/^\/offline\/page\/(\d+)$/, 'offline', (view, m) => renderItem(view, +m[1])],
  ],
  dashboard: [{ order: 30, render: homeCard }],
};
