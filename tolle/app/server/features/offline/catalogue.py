"""What can be downloaded, how big it is, and what you study often. (Phone app: web/features/offline/local.js)"""
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit

from ... import features
from ...core import db, settings, sources
from ...core.bible import BOOKS, template_vars
from ...core.open_bibles import FILES
from ...core.verse_counts import VERSES

DAYS = 30                       # "often" looks back this far
# Rough size of one saved page in KB, until you have a few pages from that source and Tolle can measure.
PAGE_KB = {"studylight": 45, "biblehub": 25, "catena": 3, "interlinear": 3, "passage": 3, "chapter": 15, "book": 3, "topic": 2, "verse": 8, "verses": 14, "verses_exact": 5}
# Seconds between two pages from the same site. bible-api.com allows 15 requests every 30 seconds.
DELAY, API_DELAY = 1.5, 2.2
# These are published for apps to call. The Free Use Bible API's terms welcome large downloads; its robots.txt is
# there to keep search engines out of millions of JSON files. So the pages of an API aren't checked against robots.txt.
API_HOSTS = {"bible-api.com", "bible.helloao.org"}
FREE_USE_DELAY = 0.4
# The sources Tolle came with when the offline library was new, for downloads that didn't note which they knew.
FIRST_KNOWN = ["bible_text", "studylight", "biblehub", "catena", "interlinear", "bst_mhc", "enduring_word", "bibleproject", "easton"]
BIBLE_KB = 2600                 # a whole translation, saved
# Words people often look up, offered next to the ones you've used yourself.
TOPICS = ("Atonement Baptism Covenant Faith Forgiveness Grace Holiness Hope Joy Justification Love Mercy Parable Peace "
          "Prayer Redemption Repentance Resurrection Righteousness Sabbath Salvation Sanctification Sin Worship").split()


def host(url: str) -> str:
    return urlsplit(url).hostname or ""


def delay(name: str) -> float:
    return API_DELAY if name == "bible-api.com" else FREE_USE_DELAY if name == "bible.helloao.org" else DELAY


# ---------------------------------------------------------------- what a pack contains
def plan(user_id: int, kind: str, key: str, options: dict, first: list[int] = ()) -> list[tuple]:
    """Every page of a pack as (source, url, label, chapter), most useful first: the Bible text and book overview,
    then chapter commentaries, then verse by verse. `first` lists chapters to do before the others."""
    translation = options.get("translation") or "web"
    out, seen = [], set()

    def add(src, tv, label, chapter, ref=None):
        url = sources.page_url(src, tv, ref)
        if url and url not in seen:
            seen.add(url)
            out.append((src, url, label, chapter))

    if kind == "bible":
        for name, _, chapters, _ in BOOKS:
            for n in range(1, chapters + 1):
                ref = sources.chapter_ref(name, n)
                add(sources.BIBLE_TEXT, template_vars(ref, key), ref["display"], n, ref)
        return out
    wanted = set(options.get("sources") or [])
    mine = [s for s in settings.get_all(user_id)["sources"] if s.get("id") in wanted]
    if kind == "topic":
        for src in mine:
            if src.get("scope") == "topic":
                add(src, sources.topic_vars(key) or {}, key, 0)
        return out
    counts = VERSES[key]
    chapters = [n for n in (options.get("chapters") or range(1, len(counts) + 1)) if 1 <= n <= len(counts)]
    chapters = [n for n in first if n in chapters] + [n for n in chapters if n not in first]
    for scopes in (("passage", "book"), ("chapter",), ("verse",)):
        for n in chapters:
            for src in mine:
                scope = src.get("scope") or "passage"
                if scope not in scopes:
                    continue
                if scope == "verse":
                    for v in range(1, counts[n - 1] + 1):
                        ref = {**sources.chapter_ref(key, n), "verse_start": v, "display": f"{key} {n}:{v}"}
                        add(src, template_vars(ref, translation), ref["display"], n, ref)
                else:
                    ref = sources.chapter_ref(key, n)
                    add(src, template_vars(ref, translation), key if scope == "book" else ref["display"],
                        0 if scope == "book" else n, ref)
    return out


# ---------------------------------------------------------------- sizes
def page_bytes(user_id: int) -> dict[str, float]:
    """Average size of your saved pages by source, once there are enough to go by."""
    return {r["source_id"]: r["n"] for r in db.q(
        "SELECT i.source_id, AVG(b.size) n FROM offline_items i JOIN offline_versions v ON v.id=i.current "
        "JOIN offline_blobs b ON b.hash=v.blob WHERE i.user_id=? GROUP BY i.source_id HAVING COUNT(*)>=5", (user_id,))}


def size_of(src: dict, measured: dict) -> float:
    return measured.get(src.get("id")) or 1024 * (PAGE_KB.get(src.get("parser") or "") or PAGE_KB.get(src.get("scope") or "passage", 8))


def saved_urls(user_id: int) -> set[str]:
    return {r["url"] for r in db.q("SELECT url FROM offline_items WHERE user_id=?", (user_id,))}


def contents(user_id: int, kind: str, key: str, chapters: list[int] | None = None, translation: str = "web") -> list[dict]:
    """The sources that have something for a book or word: pages, size, how long, and how much you already have."""
    measured, have, out = page_bytes(user_id), saved_urls(user_id), []
    for src in settings.get_all(user_id)["sources"]:
        if (src.get("scope") == "topic") != (kind == "topic"):
            continue
        pages = plan(user_id, kind, key, {"sources": [src["id"]], "chapters": chapters or [], "translation": translation})
        if not pages:
            continue
        name = host(pages[0][1])
        left = [p for p in pages if p[1] not in have]
        out.append({"id": src["id"], "name": src["name"], "kind": src.get("kind", ""), "scope": src.get("scope") or "passage",
                    "enabled": bool(src.get("enabled")), "host": name, "pages": len(pages), "saved": len(pages) - len(left),
                    "bytes": round(size_of(src, measured) * len(pages)), "seconds": round(delay(name) * len(left))})
    return out


# ---------------------------------------------------------------- what you study often
def activity(user_id: int, days: int = DAYS) -> dict[str, dict]:
    """{book: {"times": n, "chapters": [most used first]}} from every feature that reports it (Feature.activity)."""
    since = time.time() - days * 86400
    seen: dict[str, set] = {}
    chapters: dict[str, dict[int, int]] = {}
    for f in features.load():
        for e in (f.activity(user_id, since) if f.activity else []):
            day = datetime.fromtimestamp(e["at"], timezone.utc).date()
            seen.setdefault(e["book"], set()).add((f.id, e.get("key") or f"{e.get('chapter')}:{day}"))
            if e.get("chapter"):
                c = chapters.setdefault(e["book"], {})
                c[e["chapter"]] = c.get(e["chapter"], 0) + 1
    return {b: {"times": len(s), "chapters": sorted(chapters.get(b, {}), key=lambda n: (-chapters[b][n], n))}
            for b, s in sorted(seen.items(), key=lambda x: (-len(x[1]), x[0]))}


def often(user_id: int) -> list[dict]:
    """Books studied often enough to keep offline, that aren't yet and that you haven't said no to."""
    need = max(1, int(settings.get(user_id, "offline.often") or 3))
    skip = set(settings.get(user_id, "offline.dismissed") or [])
    skip |= {r["key"] for r in db.q("SELECT key FROM offline_packs WHERE user_id=? AND kind='book'", (user_id,))}
    return [{"book": b, **a} for b, a in activity(user_id).items() if a["times"] >= need and b not in skip]


def default_sources(user_id: int, kind: str) -> list[str]:
    return [s["id"] for s in settings.get_all(user_id)["sources"] if s.get("enabled") and (s.get("scope") == "topic") == (kind == "topic")]


def source_ids(user_id: int) -> list[str]:
    return [s["id"] for s in settings.get_all(user_id)["sources"]]


def new_sources(user_id: int, pack: dict) -> list[dict]:
    """Sources you use that were added after this download was set up."""
    if pack["kind"] == "bible":
        return []
    known = set(pack["options"].get("known") or FIRST_KNOWN)
    return [s for s in settings.get_all(user_id)["sources"] if s.get("enabled") and s["id"] not in known
            and (s.get("scope") == "topic") == (pack["kind"] == "topic")
            and plan(user_id, pack["kind"], pack["key"], {**pack["options"], "sources": [s["id"]]})]


def topics(user_id: int) -> list[str]:
    """Words you've used as a focus, topic or theme, then common ones."""
    from ...core.crypto import dec_json
    mine: list[str] = []
    for r in db.q("SELECT meta_enc FROM studies WHERE user_id=? ORDER BY id DESC LIMIT 200", (user_id,)):
        meta = dec_json(r["meta_enc"], {}) or {}
        for k in ("focus", "query", "theme"):
            tv = sources.topic_vars(str(meta.get(k) or ""))
            if tv and tv["topic"].capitalize() not in mine and not any(ch.isdigit() for ch in str(meta[k])):
                mine.append(tv["topic"].capitalize())
    return list(dict.fromkeys(mine[:12] + TOPICS))


def bibles() -> list[dict]:
    return [{"id": k, "name": name, "download_mb": mb, "bytes": BIBLE_KB * 1024} for k, (_, name, mb) in FILES.items()]
