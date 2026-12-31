// Work that carries on when Tolle isn't on the screen.
//
// Android: a small notification ("Tolle is working") keeps the app running until the work is done, or until you
//          swipe Tolle away. Android allows this for about six hours a day.
// iPhone and iPad: iOS gives an app about 30 seconds after you leave it, then pauses it. Work continues when you return.
// Browsers and desktop apps need nothing special.
//
// The native side is TolleBackground in mobile/plugins/local-ai.
const native = () => (window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins?.TolleBackground : null);
const holds = new Map();
let shown = '';
let showing = false;

// Whether Tolle is on the screen. On Android the page is told it's visible while work goes on in the background, because
// it would be slowed down or frozen otherwise, so document.visibilityState can't be used for this: ask onScreen().
let screenOn = null;
export const onScreen = () => (screenOn ?? true) && (screenOn != null || document.visibilityState === 'visible');
window.Capacitor?.Plugins?.TolleBackground?.addListener?.('screen', ({ on }) => {
  if (on === onScreen() && screenOn != null) return;
  screenOn = on;
  document.dispatchEvent(new Event('visibilitychange'));       // whoever listens for this asks onScreen()
});

function show() {
  showing = false;
  const P = native();
  const text = [...holds.values()].join(' · ');
  if (!P || text === shown) return;
  shown = text;
  (text ? P.start({ text }) : P.stop()).catch(() => { shown = ''; });       // Android can refuse while Tolle is in the background
}

/** Keep going for this piece of work: hold('offline', 'Saving John: 12 of 1,822'). Call again to change the words. */
export function hold(key, text) {
  const first = !holds.size;
  if (holds.get(key) === text) return;
  holds.set(key, text);
  if (first) { askOnce(); show(); } else if (!showing) { showing = true; sleep(2000).then(() => { if (showing) show(); }); }
}
export function release(key) { if (holds.delete(key)) show(); }

/** A pause that isn't stretched when Tolle is off the screen (web pages slow their timers down there). */
export function sleep(ms) {
  const P = holds.size ? native() : null;
  if (!P || ms < 20) return new Promise((r) => { setTimeout(r, ms); });
  return P.sleep({ ms: Math.round(ms) }).catch(() => new Promise((r) => { setTimeout(r, ms); }));
}

// Coming back: put the notification up again if Android took it down or refused it.
document.addEventListener('visibilitychange', () => { if (onScreen() && holds.size) { shown = ''; show(); } });

// ---------------------------------------------------------------- notifications
let asked = false;
/** Ask for permission the first time there is something to notify about. */
export async function askOnce() {
  const LN = window.Capacitor?.Plugins?.LocalNotifications;
  if (asked || !LN?.checkPermissions) return;
  asked = true;
  try { if ((await LN.checkPermissions()).display.startsWith('prompt')) await LN.requestPermissions(); } catch { /* not available */ }
}

/** Show a notification: the phone's own, the browser's, or a message inside Tolle. */
export async function notify(n) {
  const go = () => { window.focus(); if (n.action) location.hash = n.action.replace(/^#/, '#'); };
  const LN = window.Capacitor?.Plugins?.LocalNotifications;
  if (LN) {
    try {
      await LN.schedule({ notifications: [{ id: n.id % 2147483647, title: n.title, body: n.body, extra: { action: n.action } }] });
      return;
    } catch { /* fall through */ }
  }
  if ('Notification' in window && Notification.permission === 'granted') {
    try { const x = new Notification(n.title, { body: n.body, icon: 'icons/icon-192.png', tag: `tolle-${n.id}` }); x.onclick = go; return; } catch { /* Android Chrome needs a service worker */ }
  }
  const t = document.createElement('div');
  t.className = 'toast';
  t.append(Object.assign(document.createElement('strong'), { textContent: n.title }), Object.assign(document.createElement('div'), { textContent: n.body }));
  t.onclick = () => { go(); t.remove(); };
  document.getElementById('toasts').append(t);
  setTimeout(() => t.remove(), 15000);
}
