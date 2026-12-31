"""Downloads packs and checks them for changes, one pack at a time, slowly and politely.

  * Each site is asked for one page at a time with a pause in between (its own Crawl-delay if it has one).
  * robots.txt is respected: pages a site doesn't want fetched in bulk are skipped, and the pack says so.
  * Pages Tolle read recently are taken from its cache instead of asking the site again.
  * A pack can be paused, changed or removed at any moment; what's already saved stays.
"""
import json
import logging
import threading
import time

import httpx

from ... import features
from ...core import db, notify, offline, open_bibles, robots, settings, source_parsers, sources
from . import catalogue

log = logging.getLogger("tolle.offline")
RETRY = 1800                    # a site couldn't be reached: try again after this long
GIVE_UP = 3                     # failures in a row before leaving a site alone
_client = httpx.Client(timeout=60, follow_redirects=True, headers={"User-Agent": sources.UA})
_wake = threading.Event()
_thread: threading.Thread | None = None
_robots: dict[str, tuple[float, dict | None]] = {}
_last: dict[str, float] = {}
now_doing: dict[int, str] = {}  # pack id -> what's happening


def wake() -> None:
    global _thread
    if not _thread or not _thread.is_alive():
        _thread = threading.Thread(target=_loop, daemon=True, name="offline")
        _thread.start()
    _wake.set()


def _loop() -> None:
    while True:
        _wake.clear()
        try:
            while features.is_enabled("offline") and work_once():
                pass
        except Exception:
            log.exception("offline library")
        _wake.wait(60)


def work_once() -> bool:
    """Do the next pack that needs something. False when there's nothing to do."""
    r = db.q1("SELECT * FROM offline_packs WHERE (status IN ('queued','downloading') OR (status='waiting' AND retry_at<=?) "
              "OR (status='ready' AND check_started IS NOT NULL AND COALESCE(retry_at,0)<=?)) "
              "ORDER BY status='ready', auto, created_at LIMIT 1", (time.time(), time.time()))
    if not r:
        return False
    p = offline.pack_row(r)
    try:
        check(p) if p["status"] == "ready" else download(p)
    except Exception as exc:                      # never spin on one broken pack
        log.exception("offline pack %s", p["id"])
        _wait(p, f"Something went wrong ({type(exc).__name__}). Tolle will try again.")
    finally:
        now_doing.pop(p["id"], None)
    return True


def _wait(p: dict, message: str) -> None:
    fields = {"message": message, "retry_at": time.time() + RETRY}
    if p["status"] != "ready":
        fields["status"] = "waiting"
    offline.set_pack(p["id"], **fields)


# ---------------------------------------------------------------- asking a site
def _rules(url: str, name: str) -> dict | None:
    """The site's robots.txt rules, remembered for a day. None: it couldn't be reached."""
    if name in catalogue.API_HOSTS:
        return {"rules": [], "delay": 0.0}
    at, rules = _robots.get(name, (0, None))
    if time.time() - at < 86400:
        return rules
    try:
        r = _client.get(httpx.URL(url).join("/robots.txt"))
        if r.status_code >= 500 or r.status_code == 429:
            return None
        rules = robots.parse(r.text if r.status_code == 200 else "")
    except httpx.HTTPError:
        return None
    _robots[name] = (time.time(), rules)
    return rules


def ask(url: str, etag: str = "") -> dict:
    """{"is": page | same | nothing | refused | busy | unreachable, text, etag, wait}"""
    try:
        r = _client.get(url, headers={"If-None-Match": etag} if etag else {})
    except httpx.HTTPError:
        return {"is": "unreachable"}
    if r.status_code == 304:
        return {"is": "same"}
    if r.status_code in (404, 410) or (r.status_code == 403 and sources.FREE_USE in url):   # its storage says 403 for "no such file"
        return {"is": "nothing"}
    if r.status_code in (401, 403, 451):
        return {"is": "refused"}
    if r.status_code in (429, 503):
        after = r.headers.get("retry-after", "")
        return {"is": "busy", "wait": min(300, int(after)) if after.isdigit() else 60}
    if r.status_code != 200:
        return {"is": "unreachable"}
    ok, text = sources.read_page(r, url)
    return {"is": "page" if ok else "nothing", "text": text, "etag": r.headers.get("etag", "")}


def usable(src: dict, text: str) -> bool:
    """Some sites answer with a page that doesn't have what we came for (no Church Fathers on this verse)."""
    p = src.get("parser") or ""
    return p not in ("catena", "interlinear") or bool(source_parsers.PARSERS[p](text))


class _Stop:
    """Stops a run when its pack is paused, changed or removed, or the storage limit is reached."""

    def __init__(self, p: dict):
        self.p, self.n, self.full, self.halted = p, 0, False, False
        self.limit = float(settings.get(p["user_id"], "offline.max_mb") or 0) * 1e6
        self.lock = threading.Lock()

    def __call__(self) -> bool:
        if self.halted:
            return True
        r = db.q1("SELECT status, options, check_started FROM offline_packs WHERE id=?", (self.p["id"],))
        want = "ready" if self.p["status"] == "ready" else "downloading"
        if (not r or r["status"] != want or json.loads(r["options"]) != self.p["options"]
                or (want == "ready" and not r["check_started"]) or not features.is_enabled("offline")):
            self.halted = True
            return True
        with self.lock:
            self.n += 1
            look = self.n % 20 == 1
        if look and want == "downloading" and self.limit and offline.used_bytes(self.p["user_id"]) >= self.limit:
            self.full = self.halted = True
        return self.halted


def _pause(name: str, seconds: float, stop) -> None:
    """Wait until this site may be asked again."""
    until = _last.get(name, 0) + seconds
    while time.time() < until and not stop.halted:
        time.sleep(min(1, max(0, until - time.time())))
    _last[name] = time.time()


def _by_host(pages: list, url_of) -> dict[str, list]:
    hosts: dict[str, list] = {}
    for x in pages:
        hosts.setdefault(catalogue.host(url_of(x)), []).append(x)
    return hosts


def _run_hosts(hosts: dict[str, list], stop: _Stop, url_of, etag_of, handle) -> dict[str, tuple[str, int]]:
    """Read every page, one thread per site. `handle(x, answer)` files each. Returns {site: (problem, pages left out)}."""
    trouble: dict[str, tuple[str, int]] = {}

    def site(name: str, todo: list) -> None:
        rules = _rules(url_of(todo[0]), name)
        if rules is None:
            trouble[name] = ("unreachable", len(todo))
            return
        pause = max(catalogue.delay(name), rules["delay"])
        barred = [x for x in todo if not robots.allowed(rules, url_of(x))]
        todo = [x for x in todo if x not in barred] if barred else todo
        failed = refused = i = 0
        while i < len(todo):
            if stop():
                return
            _pause(name, pause, stop)
            got = ask(url_of(todo[i]), etag_of(todo[i]))
            if got["is"] in ("unreachable", "busy"):
                failed += 1
                if failed >= GIVE_UP:
                    trouble[name] = ("unreachable", len(todo) - i)
                    return
                _pause(name, got.get("wait") or pause * 4, stop)
                continue                          # the same page again
            if got["is"] == "refused":
                refused += 1
                if refused >= GIVE_UP:
                    trouble[name] = ("refused", len(todo) - i + refused - 1 + len(barred))
                    return
            else:
                failed = refused = 0
                handle(todo[i], got)
            i += 1
        if barred:
            trouble[name] = ("barred", len(barred))

    def guarded(name, todo):
        try:
            site(name, todo)
        except Exception:
            log.exception("offline: %s", name)
            trouble[name] = ("unreachable", len(todo))

    threads = [threading.Thread(target=guarded, args=(n, t), daemon=True) for n, t in hosts.items()]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return trouble


def _explain(trouble: dict[str, tuple[str, int]]) -> str:
    words = {"refused": "{} doesn't allow downloads, so {} pages were left out.",
             "barred": "{} asks not to have {} of these pages downloaded, so they were left out.",
             "unreachable": "Couldn't reach {} ({} pages to go). Tolle will try again."}
    return " ".join(words[why].format(name, n) for name, (why, n) in sorted(trouble.items()))


# ---------------------------------------------------------------- downloading
def download(p: dict) -> None:
    uid = p["user_id"]
    first = catalogue.activity(uid).get(p["key"], {}).get("chapters", []) if p["kind"] == "book" else []
    without = set(p["options"].get("deleted", []))          # pages the owner deleted from this download
    pages = [x for x in catalogue.plan(uid, p["kind"], p["key"], p["options"], first) if x[1] not in without]
    offline.set_pack(p["id"], status="downloading", total=len(pages), skipped=0, message="", retry_at=None)
    p["status"] = "downloading"
    have = {r["url"]: r["id"] for r in db.q("SELECT url, id FROM offline_items WHERE user_id=?", (uid,))}
    offline.link(p["id"], [have[x[1]] for x in pages if x[1] in have])
    todo = [x for x in pages if x[1] not in have]
    stop = _Stop(p)
    if p["kind"] == "bible":
        trouble = _whole_bible(p, todo, stop) if todo else {}
    else:
        rest = []
        for x in todo:                            # anything read in the last few weeks needn't be fetched again
            hit = sources.cached(x[1])
            if hit and usable(x[0], hit["text"]):
                offline.save_new(uid, p["id"], x[1], x[0], x[2], x[3], hit["text"], fetched_at=hit["at"])
            else:
                rest.append(x)

        def keep(x, got):
            src, url, label, chapter = x
            now_doing[p["id"]] = f"{src['name']}: {label}"
            good = got["is"] == "page" and usable(src, got["text"])
            offline.save_new(uid, p["id"], url, src, label, chapter, got["text"] if good else None, got.get("etag", ""))

        trouble = _run_hosts(_by_host(rest, lambda x: x[1]), stop, lambda x: x[1], lambda x: "", keep)
    if stop.full:
        offline.set_pack(p["id"], status="paused", message="Your storage limit is reached. Raise it in Preferences, or remove something, then continue.")
        return
    if stop.halted:
        return
    left_out = sum(n for why, n in trouble.values() if why != "unreachable")
    if any(why == "unreachable" for why, _ in trouble.values()):
        offline.set_pack(p["id"], skipped=left_out)
        _wait(p, _explain(trouble))
        return
    offline.set_pack(p["id"], status="ready", skipped=left_out, message=_explain(trouble), checked_at=time.time())


def _bible_file(translation: str, etag: str = "") -> dict:
    """The whole translation from open-bibles (see core/open_bibles.py)."""
    try:
        r = _client.get(open_bibles.url(translation), headers={"If-None-Match": etag} if etag else {}, timeout=180)
    except httpx.HTTPError:
        return {"is": "unreachable"}
    if r.status_code == 304:
        return {"is": "same"}
    if r.status_code != 200:
        return {"is": "unreachable"}
    return {"is": "page", "chapters": open_bibles.parse(r.content.decode("utf-8-sig")), "etag": r.headers.get("etag", "")}


def _whole_bible(p: dict, todo: list, stop: _Stop) -> dict:
    now_doing[p["id"]] = "Downloading the whole translation in one file…"
    got = _bible_file(p["key"])
    if got["is"] != "page":
        return {"github.com": ("unreachable", len(todo))}
    for src, url, label, chapter in todo:
        if stop():
            break
        now_doing[p["id"]] = f"Saving {label}"
        text = got["chapters"].get((label.rsplit(" ", 1)[0], chapter))
        offline.save_new(p["user_id"], p["id"], url, src, label, chapter, text, got["etag"])
    return {}


# ---------------------------------------------------------------- checking for changes
def check(p: dict) -> None:
    """Compare every saved page with the site. Nothing is replaced: differences wait for a decision."""
    uid, started = p["user_id"], p["check_started"]
    rows = db.q("SELECT i.* FROM offline_links l JOIN offline_items i ON i.id=l.item_id WHERE l.pack_id=? AND i.checked_at<? ORDER BY i.id",
                (p["id"], started))
    stop = _Stop(p)
    found = [0]
    trouble: dict = {}

    def compare(r, got):
        now_doing[p["id"]] = f"Checking {r['source_name']}: {r['label']}"
        if got["is"] == "same":
            db.ex("UPDATE offline_items SET checked_at=? WHERE id=?", (time.time(), r["id"]))
            return
        good = got["is"] == "page" and usable({"parser": r["parser"]}, got["text"])
        found[0] += offline.offer(uid, r["id"], got["text"] if good else None, got.get("etag", "")) == "changed"

    if p["kind"] == "bible":
        now_doing[p["id"]] = "Checking the whole translation…"
        got = _bible_file(p["key"], rows[0]["etag"] if rows else "") if rows else {"is": "same"}
        if got["is"] == "unreachable":
            trouble = {"github.com": ("unreachable", len(rows))}
        for r in rows if not trouble else []:
            if stop():
                return
            text = None if got["is"] == "same" else got["chapters"].get((r["label"].rsplit(" ", 1)[0], r["chapter"]))
            compare(r, got if got["is"] == "same" else {"is": "page" if text else "nothing", "text": text, "etag": got["etag"]})
    elif rows:
        # Chapters that belong to a whole Bible as well are checked with it, against the same file.
        whole = {r["item_id"] for r in db.q("SELECT l.item_id FROM offline_links l JOIN offline_packs k ON k.id=l.pack_id "
                                            "WHERE k.user_id=? AND k.kind='bible'", (uid,))}
        todo = [r for r in rows if r["id"] not in whole]
        trouble = _run_hosts(_by_host(todo, lambda r: r["url"]), stop, lambda r: r["url"], lambda r: r["etag"] if r["ok"] else "", compare)
    if stop.halted:
        return
    if any(why == "unreachable" for why, _ in trouble.values()):
        _wait(p, _explain(trouble))
    else:
        offline.set_pack(p["id"], check_started=None, checked_at=time.time(), retry_at=None, message="")
    if found[0]:
        n = found[0]
        notify.send(uid, "Saved pages have changed online",
                    f"{n} page{'s' if n > 1 else ''} of {offline.title(p)} {'differ' if n > 1 else 'differs'} from your saved copy. "
                    "Your copy stays until you decide.", "#/offline?tab=updates")


def check_item(user_id: int, item_id: int) -> str:
    """Check one page straight away."""
    r = db.q1("SELECT * FROM offline_items WHERE id=? AND user_id=?", (item_id, user_id))
    if not r:
        offline.item(user_id, item_id)            # raises the 404
    name = catalogue.host(r["url"])
    rules = _rules(r["url"], name)
    if rules is None:
        return "unreachable"
    if not robots.allowed(rules, r["url"]):
        return "refused"
    got = ask(r["url"], r["etag"] if r["ok"] else "")
    if got["is"] in ("unreachable", "busy", "refused"):
        return got["is"]
    if got["is"] == "same":
        db.ex("UPDATE offline_items SET checked_at=? WHERE id=?", (time.time(), item_id))
        return "same"
    good = got["is"] == "page" and usable({"parser": r["parser"]}, got["text"])
    return offline.offer(user_id, item_id, got["text"] if good else None, got.get("etag", ""))


# ---------------------------------------------------------------- once an hour
EVERY = {"monthly": 30 * 86400, "quarterly": 91 * 86400}
_ticked = [0.0]


def tick() -> None:
    wake()
    if time.time() - _ticked[0] < 3600:
        return
    _ticked[0] = time.time()
    for u in db.q("SELECT id FROM users WHERE disabled=0"):
        housekeeping(u["id"])


def housekeeping(user_id: int) -> None:
    """Start the checks that are due, and keep a book you've been studying often."""
    general = settings.get(user_id, "offline.check")
    for r in db.q("SELECT * FROM offline_packs WHERE user_id=? AND status='ready' AND check_started IS NULL", (user_id,)):
        every = EVERY.get(r["check_every"] or general)
        if every and time.time() - (r["checked_at"] or r["created_at"]) > every:
            offline.set_pack(r["id"], check_started=time.time(), retry_at=None)
    if settings.get(user_id, "offline.auto") != "auto":
        return
    if db.q1("SELECT 1 FROM offline_packs WHERE user_id=? AND status!='ready'", (user_id,)):
        return                                    # one at a time
    for s in catalogue.often(user_id)[:1]:
        chosen, room = [], float(settings.get(user_id, "offline.max_mb") or 0) * 1e6 - offline.used_bytes(user_id)
        translation = settings.get(user_id, "bible.translation")
        for c in sorted(catalogue.contents(user_id, "book", s["book"], None, translation), key=lambda c: c["bytes"]):
            if c["enabled"] and c["bytes"] <= room:
                chosen.append(c["id"])
                room -= c["bytes"]
        if chosen:
            add_pack(user_id, "book", s["book"], {"chapters": [], "sources": chosen, "translation": translation,
                                                       "known": catalogue.source_ids(user_id)}, auto=True)
            notify.send(user_id, f"Saving {s['book']} for offline use",
                        f"You've studied it {s['times']} times this month, so Tolle is keeping it. Tap to see or change what's downloaded.",
                        "#/offline")


def add_pack(user_id: int, kind: str, key: str, options: dict, auto: bool = False) -> int:
    """Start a download, or change what an existing one includes."""
    now = time.time()
    r = db.q1("SELECT * FROM offline_packs WHERE user_id=? AND kind=? AND key=?", (user_id, kind, key))
    if r:
        old = json.loads(r["options"])
        if kind != "bible":                       # what was deleted stays deleted, except from a site only just ticked
            fresh = {x[1] for x in catalogue.plan(user_id, kind, key, {**options, "sources": [s for s in options["sources"] if s not in old["sources"]]})}
            options = {**options, "deleted": [u for u in old.get("deleted", []) if u not in fresh]}
        offline.set_pack(r["id"], options=json.dumps(options), status="queued", message="", retry_at=None, check_started=None)
        offline.unlink(user_id, r["id"], {x[1] for x in catalogue.plan(user_id, kind, key, options)})
        pid = r["id"]
    else:
        pid = db.ex("INSERT INTO offline_packs(user_id,kind,key,options,auto,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
                    (user_id, kind, key, json.dumps(options), 1 if auto else 0, now, now))
    wake()
    return pid
