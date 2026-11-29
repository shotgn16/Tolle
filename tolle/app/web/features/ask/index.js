// Ask: any question about the Bible or about life – Tolle finds the passages, reads the sources and answers.
import { askBox, render } from './views.js';

export default {
  id: 'ask',
  local: () => import('./local.js'),   // used when the app runs on its own (no server)
  tasks: { ask: 'Answer' },            // how this feature's AI tasks are named on the Tasks screen
  nav: [{ route: 'ask', href: '#/ask', icon: 'ask', label: 'Ask', group: null, tab: 'Ask', order: 0.5 }],
  routes: [
    [/^\/ask$/, 'ask', (view, m, q) => render(view, null, q)],
    [/^\/ask\/(\d+)$/, 'ask', (view, m, q) => render(view, +m[1], q)],
  ],
  hero: [askBox],                      // the "Ask anything" box at the top of the home screen
};
