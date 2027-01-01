"""Fetch and cache research material from Bible study websites.

Sources are URL templates the user can edit in Settings → Sources, so a site
changing its URL layout never breaks the app permanently. Pages are cached for
30 days to keep load on those sites low; results are always linked back to the
original page in the AI output.

Pages a person has saved in their offline library (core/offline.py) come before
all of that, unless they choose otherwise. ``read`` decides, and says where each
text came from:  offline (their saved copy) | cache (a recent copy) | online | none
"""
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
from bs4 import BeautifulSoup

from . import db, my_files, offline, open_bibles, source_parsers
from .bible import BOOK_BY_NAME, BOOK_CODES, BOOKS, parse_refs, template_vars
from .crypto import dec, enc

CACHE_TTL = 30 * 86400
_VERSE_LINE = re.compile(r"^(.+?) (\d+):(\d+) (.*)$")
UA = "Mozilla/5.0 (compatible; Tolle/0.1; personal Bible study; +https://github.com/shotgn16/Tolle)"
_client = httpx.Client(timeout=25, follow_redirects=True, headers={"User-Agent": UA})


def _extract_html(html: str) -> str:
    soup = BeautifulSoup(html, "html.parser")
    for tag in soup(["script", "style", "noscript", "nav", "header", "footer", "aside", "form", "svg", "iframe"]):
        tag.decompose()
    main = soup.find("article") or soup.find("main") or soup.find(id="content") or soup.body or soup
    text = main.get_text("\n", strip=True)
    # Short lines are mostly menu clutter – but keep numbers (Strong's) and Greek/Hebrew words.
    lines = [ln for ln in (l.strip() for l in text.splitlines()) if len(ln) > 2 or ln.isdigit() or any(ord(c) > 127 and c.isalpha() for c in ln)]
    return "\n".join(lines)


def _extract_bible_api(raw: str) -> str:
    data = json.loads(raw)
    if "verses" in data:
        return "\n".join(f"{v['book_name']} {v['chapter']}:{v['verse']} {' '.join(v['text'].split())}" for v in data["verses"])
    return data.get("text", "")


FREE_USE = "bible.helloao.org"
_NAME_OF = {code: name for name, code in BOOK_CODES.items()}


def _plain(content) -> str:
    """A verse's content: strings, formatted text, line breaks and footnote marks."""
    parts = []
    for x in content if isinstance(content, list) else [content]:
        if isinstance(x, str):
            parts.append(x)
        elif isinstance(x, dict):
            parts.append("\n" if x.get("lineBreak") else str(x.get("text") or ""))
    lines = [" ".join(ln.split()) for ln in " ".join(parts).split("\n")]
    return "\n".join(ln for ln in lines if ln)


def _extract_free_use(raw: str) -> str:
    """A chapter from the Free Use Bible API: a commentary, cross references, original words, or people and places."""
    chapter = json.loads(raw).get("chapter") or {}
    out = []
    intro = _plain(chapter.get("introduction") or "")
    if intro:
        out.append(f"[0] {intro}")
    for v in chapter.get("content") or []:
        if v.get("references"):
            refs = []
            for r in v["references"][:12]:
                end = f"-{r['endVerse']}" if r.get("endVerse") else ""
                refs.append(f"{_NAME_OF.get(r['book'], r['book'])} {r['chapter']}:{r['verse']}{end}")
            out.append(f"[{v['verse']}] {'; '.join(refs)}")
        elif v.get("words"):
            words = []
            for w in v["words"]:
                notes = ", ".join(x for x in (w.get("transliteration"), w.get("strongs")) if x)
                grammar = w.get("parsingFull") or w.get("parsing")
                words.append(f"{w.get('text', '')} ({notes}) – {w.get('gloss') or '–'}" + (f" [{grammar}]" if grammar else ""))
            out.append(f"[{v['verse']}] " + "\n".join(words))
        elif v.get("type") == "verse":
            text = _plain(v.get("content"))
            if text:
                out.append(f"[{v['number']}] {text}")
    for key, title in (("people", "People"), ("places", "Places"), ("events", "Events")):
        found = [f"{x['name']} (verse{'s' if len(x['verses']) > 1 else ''} {', '.join(map(str, x['verses'][:8]))})"
                 for x in chapter.get(key) or [] if x.get("verses")]
        if found:
            out.append(f"{title}: {'; '.join(found)}")
    return "\n".join(out)


TOPICS_SITE = "openbible.info/topics/"
_VOTED = re.compile(r"^(?:[1-3] )?[A-Z][A-Za-z]+(?: [A-Za-z]+){0,2} \d+:\d+(?:-\d+)?$")


def _extract_topics(html: str) -> str:
    """OpenBible.info's page on a topic: its references with their votes, best first. The verses' words are left out."""
    plain = re.sub(r"<[^>]*>", "\n", re.sub(r"<(script|style)\b.*?</\1>", "", html, flags=re.S | re.I))
    lines = [ln.strip() for ln in plain.split("\n") if ln.strip()]
    out = []
    for n, ln in enumerate(lines):
        votes = re.search(r"([\d,]+) helpful vote", " ".join(lines[n + 1:n + 6])) if _VOTED.match(ln) else None
        if votes:
            out.append(f"{ln} ({votes.group(1)} votes)")
    return "Passages readers found most helpful on this:\n" + "\n".join(out[:40]) if out else ""


def _settled(text: str) -> bool:
    """The site answered that it doesn't have the page (as opposed to: couldn't be reached, or was busy)."""
    return not re.match(r"HTTP (5\d\d|429|408)$|\w*(Error|Timeout|Exception|Redirects): ", text)


def read_page(resp, url: str) -> tuple[bool, str]:
    """The readable text of an answer from a site: (found, text)."""
    if resp.status_code != 200:
        return False, f"HTTP {resp.status_code}"
    ctype = resp.headers.get("content-type", "")
    if FREE_USE in url:
        text = _extract_free_use(resp.text)
        return len(text) > 40, text
    if TOPICS_SITE in url:
        text = _extract_topics(resp.text)
        return bool(text), text
    text = _extract_bible_api(resp.text) if "bible-api.com" in url or "json" in ctype else _extract_html(resp.text)
    return len(text) > 40, text


def cached(url: str) -> dict | None:
    """The recent copy of a page, if there is one that's still fresh."""
    row = db.q1("SELECT * FROM source_cache WHERE url=?", (url,))
    if row and row["ok"] and time.time() - row["fetched_at"] < CACHE_TTL:
        return {"text": dec(row["text_enc"]) or "", "at": row["fetched_at"]}
    return None


def fetch(url: str, force: bool = False) -> tuple[bool, str]:
    r = fetch_info(url, force)
    return r["ok"], r["text"]


def fetch_info(url: str, force: bool = False) -> dict:
    """{ok, text, origin: online | cache | none, at}"""
    def out(ok, text, origin, at=None):
        return {"ok": ok, "text": text, "origin": origin if ok else "none", "at": at}

    row = db.q1("SELECT * FROM source_cache WHERE url=?", (url,))
    old = (dec(row["text_enc"]) or "") if row else ""
    # Only good pages and "not found" answers are kept; a page that couldn't be reached is tried again next time.
    if row and not force and time.time() - row["fetched_at"] < CACHE_TTL and (row["ok"] or _settled(old)):
        return out(bool(row["ok"]), old, "cache", row["fetched_at"])
    ok, text = False, ""
    try:
        ok, text = read_page(_client.get(url), url)
    except Exception as exc:  # network problems shouldn't kill a study
        text = f"{type(exc).__name__}: {exc}"
    if not ok and not _settled(text):    # offline: an older copy is better than none
        return out(True, old, "cache", row["fetched_at"]) if row and row["ok"] else out(False, text, "none")
    now = time.time()
    db.ex(
        "INSERT INTO source_cache(url,fetched_at,ok,text_enc) VALUES(?,?,?,?) "
        "ON CONFLICT(url) DO UPDATE SET fetched_at=excluded.fetched_at, ok=excluded.ok, text_enc=excluded.text_enc",
        (url, now, 1 if ok else 0, enc(text)),
    )
    return out(ok, text, "online", now)


def read(url: str, user_id: int | None = None, ref: dict | None = None, chapter_url=None) -> dict:
    """One page for this person: their saved copy first, unless they chose the sites first (Offline library → Preferences)."""
    mode = offline.mode(user_id)
    saved = offline.find(user_id, url, ref, chapter_url) if user_id else None
    if saved and not saved["ok"] and mode != "only" and time.time() - saved["saved_at"] > CACHE_TTL:
        saved = None                 # "the site has nothing here" is worth asking again after a while
    if saved and (mode != "online"):
        return {"ok": saved["ok"], "text": saved["text"], "origin": "offline" if saved["ok"] else "none", "at": saved["saved_at"]}
    if mode == "only":
        return {"ok": False, "text": "Not in your offline library.", "origin": "none", "at": None}
    got = fetch_info(url)
    if saved and not got["ok"]:
        return {"ok": saved["ok"], "text": saved["text"], "origin": "offline" if saved["ok"] else "none", "at": saved["saved_at"]}
    if user_id and got["origin"] == "online":
        item = offline.item_by_url(user_id, url)      # compared with the saved copy; a difference waits for a decision
        if item:
            offline.offer(user_id, item["id"], got["text"])
    return got


BIBLE_TEXT = {"id": "bible_text", "name": "Bible text (bible-api.com)", "scope": "passage",
              "url": "https://bible-api.com/{ref_q}?translation={translation}"}


def chapter_ref(book: str, chapter_no: int) -> dict:
    return {"book": book, "slug": BOOK_BY_NAME[book][1], "chapter": chapter_no, "verse_start": None, "verse_end": None,
            "chapter_end": None, "display": f"{book} {chapter_no}"}


def page_url(src: dict, tv: dict, ref: dict | None = None) -> str | None:
    """A source's address for a reference (or topic); None if the template doesn't fit it."""
    if ref and src.get("only") == "ot" and BOOKS.index(BOOK_BY_NAME[ref["book"]]) >= 39:
        return None                  # this work covers the Old Testament only
    try:
        url = src["url"].format(**tv)
    except (KeyError, IndexError, ValueError):
        return None
    if ref and "bible-api.com" in url and not ref.get("verse_start") and BOOK_BY_NAME[ref["book"]][2] == 1:
        url += "&single_chapter_book_matching=indifferent"     # otherwise "Jude 1" means only verse 1
    return url


def chapter(book: str, chapter_no: int, translation: str, user_id: int | None = None) -> dict:
    ref = chapter_ref(book, chapter_no)
    url = page_url(BIBLE_TEXT, template_vars(ref, translation), ref)
    got = read(url, user_id)
    verses = []
    if got["ok"]:
        for line in got["text"].splitlines():
            # "John 3:16 For God so loved..."
            m = _VERSE_LINE.match(line)
            if m:
                verses.append({"verse": int(m.group(3)), "text": m.group(4)})
    out = {"ok": got["ok"], "book": book, "chapter": chapter_no, "translation": translation, "verses": verses,
           "source": url, "origin": got["origin"], "saved_at": got["at"], "item_id": None, "saved_in": []}
    if user_id and got["origin"] == "offline":
        out["item_id"] = offline.item_by_url(user_id, url)["id"]
    if user_id and not verses:       # say which translations of this chapter are saved
        for t in open_bibles.FILES:
            r = offline.item_by_url(user_id, page_url(BIBLE_TEXT, template_vars(ref, t), ref))
            if r and r["ok"]:
                out["saved_in"].append(t)
    return out


def topic_vars(topic: str) -> dict | None:
    """URL parts for a dictionary look-up of a topic word (e.g. "love" → l/love). Short topics only."""
    words = re.findall(r"[a-z]+", (topic or "").lower())
    if not words or len(words) > 2:
        return None
    slug = "-".join(words)
    return {"topic": " ".join(words), "topic_slug": slug, "topic_under": "_".join(words), "topic_letter": slug[0]}


def plan(refs: list[dict], sources: list[dict], translation: str, topics: list[str] | None = None) -> list[tuple]:
    """Which pages to read: (source, url, label) for every enabled source and reference (or topic)."""
    urls, seen = [], set()

    def add(src, tv, label, ref=None):
        url = page_url(src, tv, ref)
        if url and url not in seen:
            seen.add(url)
            urls.append((src, url, label))

    for src in sources:
        if not src.get("enabled"):
            continue
        if src.get("scope") == "topic":
            for t in (topics or [])[:3]:
                tv = topic_vars(t)
                if tv:
                    add(src, tv, t)
            continue
        for ref in refs[:8]:
            add(src, template_vars(ref, translation), ref["display"], ref)
    return urls


MIN_ROOM = 1200          # less of a page than this isn't worth sending
_BIBLE = ("text", "related")
_PICK_ORDER = ["text", "mine", "commentaries", "language", "crossrefs", "commentary", "historical", "pastoral", "dictionary", "context", "overview"]


def _most_varied(good: list[dict], room: int) -> list[dict]:
    """When there isn't room for every page (small models), take turns between the kinds of source, heaviest first."""
    if len(good) <= room:
        return good
    kinds: dict[str, list[dict]] = {}
    for r in good:
        kinds.setdefault(r["kind"], []).append(r)
    turns = [sorted(kinds[k], key=lambda r: -r["weight"]) for k in sorted(kinds, key=lambda k: _PICK_ORDER.index(k) if k in _PICK_ORDER else 99)]
    chosen: list[dict] = []
    for n in range(len(good)):
        chosen += [t[n] for t in turns if n < len(t)]
    ids = {id(r) for r in chosen[:room]}
    return [r for r in good if id(r) in ids]


def share(results: list[dict], budget: int) -> None:
    """Share the character budget between the pages, by each source's weight (in place)."""
    # The Bible's own words first: up to a third of the room, short passages whole.
    texts = sorted((r for r in results if r["ok"] and r["kind"] in _BIBLE), key=lambda r: len(r["text"]))
    left = budget // 3
    for n, r in enumerate(texts):
        room = max(300, left // (len(texts) - n))
        if len(r["text"]) > room:
            r["text"] = r["text"][:room] + "\n[…trimmed]"
        left -= min(room, len(r["text"]))
        budget -= min(room, len(r["text"]))
    results = [r for r in results if r["kind"] not in _BIBLE]
    good = _most_varied([r for r in results if r["ok"]], max(3, budget // MIN_ROOM))
    for r in results:
        if r["ok"] and not any(r is g for g in good):
            r.update(text="", sections=[], used=False)       # read, but there was no room for it
    if not good:
        return
    total = sum(r["weight"] for r in good)
    for r in good:
        room = max(MIN_ROOM, int(budget * r["weight"] / total))
        if r.get("sections"):
            r["sections"] = source_parsers.pick(r["sections"], room)
            r["text"] = ""
        elif len(r["text"]) > room:
            r["text"] = r["text"][:room] + "\n[…trimmed]"


def gather(refs: list[dict], sources: list[dict], translation: str, budget: int,
           progress=lambda msg: None, topics: list[str] | None = None, user_id: int | None = None,
           skip_study: int | None = None, related: list[dict] | None = None) -> list[dict]:
    """Read every enabled source for the references (and topic words), add your own files, and fit them to the budget.

    related: further passages (core/trail.py), of which only the Bible text is read.
    Returns [{name, kind, ref, url, ok, text, sections, origin, saved_at}]. Pages that hold many works (StudyLight,
    Bible Hub, Catena Bible) are split into those works so each is represented, see source_parsers.
    """
    urls = plan(refs, sources, translation, topics)
    mine = my_files.gather(user_id, refs, topics, skip_study) if user_id else []
    if not urls and not mine:
        return []
    progress(f"Reading {len(urls)} study pages…")
    done = [0]

    def read_one(item):
        src, url, label = item
        ref = next(iter(parse_refs(label, limit=1)), None) if src.get("scope") == "passage" else None
        got = read(url, user_id, ref, lambda n: _chapter_url(src, ref, n, translation))
        ok, text = got["ok"], got["text"]
        done[0] += 1
        progress(f"Read {src['name']} for {label} ({done[0]}/{len(urls)})")
        sections = []
        parser = source_parsers.PARSERS.get(src.get("parser") or "")
        if ok and parser:
            sections = parser(text)
            if not sections and src.get("parser") in ("catena", "interlinear"):
                ok = False          # the page didn't have what we came for
        elif ok and src.get("parser") in source_parsers.BY_VERSE:
            text = source_parsers.only_verses(text, next(iter(parse_refs(label, limit=1)), None), src["parser"] == "verses_exact")
            ok = bool(text)
        return {"name": src["name"], "kind": src.get("kind", ""), "ref": label, "url": url, "ok": ok,
                "text": text if ok else "", "sections": sections, "origin": got["origin"] if ok else "none",
                "saved_at": got["at"] if ok else None, "used": ok, "weight": float(src.get("weight") or 1)}

    with ThreadPoolExecutor(max_workers=6) as pool:
        results = mine + list(pool.map(read_one, urls))
        if related:
            progress("Reading the related passages…")
            bible = next((s for s in sources if s.get("enabled") and s.get("kind") == "text" and s.get("scope") == "passage"), BIBLE_TEXT)
            results += together(list(pool.map(read_one, [
                (bible, page_url(bible, template_vars(r, translation), r), r["display"]) for r in related])))
    share(results, budget)
    saved = sum(r["origin"] == "offline" for r in results)
    if saved:
        progress(f"Using {saved} saved page{'s' if saved > 1 else ''} and {sum(r['origin'] in ('online', 'cache') for r in results)} from the sites")
    return results


def together(found: list[dict]) -> list[dict]:
    """Several short passages as one block."""
    good = [r for r in found if r["ok"]]
    if not good:
        return []
    return [{**good[0], "kind": "related", "ref": "; ".join(r["ref"] for r in good), "text": "\n".join(r["text"] for r in good)}]


def _chapter_url(src: dict, ref: dict, n: int, translation: str) -> str:
    ch = chapter_ref(ref["book"], n)
    return page_url(src, template_vars(ch, translation), ch) or ""


def preview(r: dict) -> str:
    """What a source found, for the Test button in Settings → Sources."""
    if r.get("sections"):
        names = ", ".join(s["label"] for s in r["sections"][:12])
        more = f" and {len(r['sections']) - 12} more" if len(r["sections"]) > 12 else ""
        return f"{len(r['sections'])} works used: {names}{more}\n\n{r['sections'][0]['text'][:300]}"
    return r["text"][:500]


_KIND_ORDER = ["text", "related", "mine", "commentaries", "commentary", "historical", "language", "crossrefs", "pastoral", "dictionary", "context", "overview", "other"]


def format_for_prompt(results: list[dict]) -> str:
    good = sorted((r for r in results if r["ok"]), key=lambda r: _KIND_ORDER.index(r["kind"]) if r["kind"] in _KIND_ORDER else 99)
    blocks = []
    for r in good:
        head = f"### SOURCE: {r['name']} — {'related passages: ' if r['kind'] == 'related' else ''}{r['ref']}\n" + ("The user's own file" if r["url"].startswith("#") else f"URL: {r['url']}")
        if r.get("sections"):
            parts = "\n\n".join(f"#### {s['label']} · {s['group']}\n{s['text']}" for s in r["sections"])
            blocks.append(f"{head}\n{parts}")
        elif r["text"]:
            blocks.append(f"{head}\n{r['text']}")
    return "\n\n".join(blocks) if blocks else "(No external sources could be retrieved.)"
