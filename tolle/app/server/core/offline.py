"""The offline library: study material a person has chosen to keep, and everything that happens to it.

    packs     what you asked to keep: a book of the Bible, a dictionary word, or a whole translation
    items     one page of a pack (a chapter, or one site's page for a verse), found by its address
    versions  every text an item has had: current, previous, pending (found online, waiting for your
              decision) and declined
    log       what was changed, and when

Two rules hold everywhere:
  * A page keeps the same text the online path produces, so studies and the reader use either one.
  * Nothing replaces a saved text except a decision by its owner: ``decide``, ``edit`` or ``restore``.
    Whatever is found online goes through ``offer``, which only ever files it as pending.

Texts are compressed, encrypted and stored once each, however many people or versions share them.
web/core/local/offline.js is the phone app's copy of this module.
"""
import hashlib
import json
import re
import time
import zlib

from fastapi import HTTPException

from . import db, settings, source_parsers
from .crypto import dec_bytes, enc_bytes

DEFAULTS = {
    "offline.mode": "offline",       # offline (saved copy first) | online (site first, saved copy without a connection) | only
    "offline.auto": "auto",          # auto | ask | off – books you study often
    "offline.often": 3,              # …which means this many times in 30 days
    "offline.max_mb": 500,           # downloads stop here
    "offline.check": "quarterly",    # never | monthly | quarterly – look for changes online (you decide on each)
    "offline.wifi_only": True,       # phone app: download on Wi-Fi only
    "offline.folder": False,         # phone app: keep a readable copy in the phone's own files
    "offline.keep_versions": 10,     # earlier texts kept for each page
    "offline.dismissed": [],         # books you said no to
}
settings.register_defaults(DEFAULTS)

_VERSE = re.compile(r"^.+? (\d+:\d+) (.*)$")


def mode(user_id: int | None) -> str:
    return settings.get(user_id, "offline.mode") if user_id else "offline"


# ---------------------------------------------------------------- texts
def fingerprint(text: str, parser: str = "") -> str:
    """What counts as "the same text": the wording, not spacing, menus or how the site spells the book's name."""
    split = source_parsers.PARSERS.get(parser or "")
    sections = split(text) if split else []
    if sections:
        text = "\n".join(f"{s['label']}\n{s['text']}" for s in sections)
    lines = []
    for line in text.splitlines():
        line = " ".join(line.split())
        m = _VERSE.match(line)
        if line:
            lines.append(f"{m.group(1)} {m.group(2)}" if m else line)
    return hashlib.sha256("\n".join(lines).encode()).hexdigest()


def _keep(c, text: str) -> str:
    raw = text.encode()
    name = hashlib.sha256(raw).hexdigest()
    if not c.execute("SELECT 1 FROM offline_blobs WHERE hash=?", (name,)).fetchone():
        data = enc_bytes(zlib.compress(raw, 6))
        c.execute("INSERT INTO offline_blobs(hash,data,size) VALUES(?,?,?)", (name, data, len(data)))
    return name


def _text(blob: str) -> str:
    r = db.q1("SELECT data FROM offline_blobs WHERE hash=?", (blob,))
    return zlib.decompress(dec_bytes(r["data"])).decode() if r else ""


def _sweep(c) -> None:
    c.execute("DELETE FROM offline_blobs WHERE hash NOT IN (SELECT blob FROM offline_versions)")


def _log(c, user_id: int, action: str, label: str, item_id: int | None = None) -> None:
    c.execute("INSERT INTO offline_log(user_id,item_id,action,label,at) VALUES(?,?,?,?,?)",
              (user_id, item_id, action, label, time.time()))


def item_name(r) -> str:
    return f"{r['label']} – {r['source_name']}"


# ---------------------------------------------------------------- reading
def item_by_url(user_id: int, url: str):
    return db.q1("SELECT * FROM offline_items WHERE user_id=? AND url=?", (user_id, url))


def _saved(r) -> dict:
    if not r["ok"]:
        return {"ok": False, "text": "", "saved_at": r["checked_at"]}
    v = db.q1("SELECT blob, created_at FROM offline_versions WHERE id=?", (r["current"],))
    return {"ok": True, "text": _text(v["blob"]), "saved_at": v["created_at"]}


def find(user_id: int, url: str, ref: dict | None = None, chapter_url=None) -> dict | None:
    """The saved copy of a page: {ok, text, saved_at}, or None if it isn't in the library.

    A passage (John 3:16-18, Genesis 1-3) is cut out of saved chapters: ``chapter_url(n)`` gives the
    address of chapter n of the same source.
    """
    r = item_by_url(user_id, url)
    if r:
        return _saved(r)
    if not ref or not chapter_url:
        return None
    last = max(ref.get("chapter_end") or 0, ref["chapter"])
    lines, oldest = [], None
    for n in range(ref["chapter"], last + 1):
        r = item_by_url(user_id, chapter_url(n))
        if not r or not r["ok"]:
            return None
        got = _saved(r)
        oldest = min(oldest or got["saved_at"], got["saved_at"])
        lines += got["text"].splitlines()
    if ref.get("verse_start"):
        first, end = ref["verse_start"], ref.get("verse_end") or ref["verse_start"]
        cut = []
        for line in lines:
            m = _VERSE.match(line)
            if m and first <= int(m.group(1).split(":")[1]) <= end:
                cut.append(line)
        lines = cut
    return {"ok": True, "text": "\n".join(lines), "saved_at": oldest} if lines else None


# ---------------------------------------------------------------- saving and comparing
def save_new(user_id: int, pack_id: int, url: str, src: dict, label: str, chapter: int, text: str | None, etag: str = "",
             fetched_at: float | None = None) -> None:
    """Keep a page that isn't in the library yet (text None: the site has nothing there). Never overwrites."""
    now = time.time()
    fetched_at = fetched_at or now
    with db.tx() as c:
        if not c.execute("SELECT 1 FROM offline_packs WHERE id=?", (pack_id,)).fetchone():
            return                                   # the pack was removed while this page was on its way
        r = c.execute("SELECT id FROM offline_items WHERE user_id=? AND url=?", (user_id, url)).fetchone()
        iid = r["id"] if r else c.execute(
            "INSERT INTO offline_items(user_id,url,source_id,source_name,parser,label,chapter,ok,etag,fetched_at,checked_at)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (user_id, url, src.get("id") or "", src.get("name") or "", src.get("parser") or "", label, chapter,
             0 if text is None else 1, etag, fetched_at, now)).lastrowid
        if not r and text is not None:
            _first_version(c, user_id, iid, src.get("parser") or "", text, fetched_at)
        c.execute("INSERT OR IGNORE INTO offline_links(pack_id,item_id) VALUES(?,?)", (pack_id, iid))


def _first_version(c, user_id, iid, parser, text, at) -> None:
    vid = c.execute("INSERT INTO offline_versions(item_id,user_id,blob,fp,origin,state,created_at) VALUES(?,?,?,?,?,?,?)",
                    (iid, user_id, _keep(c, text), fingerprint(text, parser), "download", "current", at)).lastrowid
    c.execute("UPDATE offline_items SET ok=1, current=? WHERE id=?", (vid, iid))


def offer(user_id: int, item_id: int, text: str | None, etag: str = "") -> str:
    """Compare what the site has now with the saved copy, and never replace it.

    Returns same | changed (now waiting for a decision) | waiting (it already was) | declined (you kept yours
    over exactly this text) | gone (the site no longer has the page) | new (there was nothing saved here).
    """
    now = time.time()
    with db.tx() as c:
        r = c.execute("SELECT * FROM offline_items WHERE id=? AND user_id=?", (item_id, user_id)).fetchone()
        if not r:
            return "same"
        if text is None:
            gone = bool(r["ok"])
            c.execute("UPDATE offline_items SET checked_at=?, note=? WHERE id=?",
                      (now, "The site no longer has this page. Your copy is kept." if gone else "", item_id))
            return "gone" if gone else "same"
        c.execute("UPDATE offline_items SET checked_at=?, note='', etag=? WHERE id=?", (now, etag, item_id))
        if not r["ok"]:
            _first_version(c, user_id, item_id, r["parser"], text, now)
            c.execute("UPDATE offline_items SET fetched_at=? WHERE id=?", (now, item_id))
            return "new"
        fp = fingerprint(text, r["parser"])
        versions = {v["state"]: v for v in c.execute(
            "SELECT * FROM offline_versions WHERE item_id=? AND state IN ('current','pending') ", (item_id,))}
        if versions["current"]["fp"] == fp:
            c.execute("DELETE FROM offline_versions WHERE item_id=? AND state='pending'", (item_id,))
            return "same"
        if "pending" in versions and versions["pending"]["fp"] == fp:
            return "waiting"
        if c.execute("SELECT 1 FROM offline_versions WHERE item_id=? AND state='declined' AND fp=?", (item_id, fp)).fetchone():
            return "declined"
        c.execute("DELETE FROM offline_versions WHERE item_id=? AND state='pending'", (item_id,))
        c.execute("INSERT INTO offline_versions(item_id,user_id,blob,fp,origin,state,created_at) VALUES(?,?,?,?,?,?,?)",
                  (item_id, user_id, _keep(c, text), fp, "update", "pending", now))
        return "changed"


# ---------------------------------------------------------------- the owner's decisions
def _item(c, user_id: int, item_id: int):
    r = c.execute("SELECT * FROM offline_items WHERE id=? AND user_id=?", (item_id, user_id)).fetchone()
    if not r:
        raise HTTPException(404, "That page isn't in your offline library.")
    return r


def _make_current(c, user_id: int, r, version_id: int) -> None:
    now = time.time()
    c.execute("UPDATE offline_versions SET state='previous', decided_at=? WHERE item_id=? AND state='current'", (now, r["id"]))
    c.execute("UPDATE offline_versions SET state='current', decided_at=? WHERE id=?", (now, version_id))
    c.execute("UPDATE offline_items SET current=?, ok=1 WHERE id=?", (version_id, r["id"]))
    keep = max(1, int(settings.get(user_id, "offline.keep_versions") or 10))
    c.execute("DELETE FROM offline_versions WHERE item_id=? AND state IN ('previous','declined') AND id NOT IN "
              "(SELECT id FROM offline_versions WHERE item_id=? AND state IN ('previous','declined') "
              "ORDER BY decided_at DESC, id DESC LIMIT ?)", (r["id"], r["id"], keep))


def decide(user_id: int, version_ids: list[int] | None, accept: bool) -> int:
    """Use the online text (accept) or keep yours. None = everything that is waiting."""
    with db.tx() as c:
        rows = c.execute("SELECT * FROM offline_versions WHERE user_id=? AND state='pending'", (user_id,)).fetchall()
        rows = [v for v in rows if version_ids is None or v["id"] in version_ids]
        for v in rows:
            r = _item(c, user_id, v["item_id"])
            if accept:
                _make_current(c, user_id, r, v["id"])
            else:
                c.execute("UPDATE offline_versions SET state='declined', decided_at=? WHERE id=?", (time.time(), v["id"]))
            _log(c, user_id, "updated" if accept else "kept", item_name(r), r["id"])
        if rows:
            _sweep(c)
        return len(rows)


def edit(user_id: int, item_id: int, text: str) -> None:
    """Replace the saved text with the owner's own; the earlier text stays in its history."""
    text = (text or "").strip()
    if not text:
        raise HTTPException(400, "Write something first. To remove a page, change what the download includes.")
    with db.tx() as c:
        r = _item(c, user_id, item_id)
        if r["source_id"] == "bible_text" and not any(_VERSE.match(ln) for ln in text.splitlines()):
            raise HTTPException(400, "Keep one verse on each line, starting with its reference (for example “John 3:16 For God so…”).")
        vid = c.execute("INSERT INTO offline_versions(item_id,user_id,blob,fp,origin,state,created_at) VALUES(?,?,?,?,?,?,?)",
                        (item_id, user_id, _keep(c, text), fingerprint(text, r["parser"]), "edit", "previous", time.time())).lastrowid
        _make_current(c, user_id, r, vid)
        _log(c, user_id, "edited", item_name(r), item_id)
        _sweep(c)


def restore(user_id: int, item_id: int, version_id: int) -> None:
    with db.tx() as c:
        r = _item(c, user_id, item_id)
        v = c.execute("SELECT * FROM offline_versions WHERE id=? AND item_id=? AND state IN ('previous','declined')",
                      (version_id, item_id)).fetchone()
        if not v:
            raise HTTPException(404, "That version is no longer kept.")
        _make_current(c, user_id, r, version_id)
        _log(c, user_id, "restored", item_name(r), item_id)
        _sweep(c)


# ---------------------------------------------------------------- looking around
def _version(v, text: bool = False) -> dict:
    d = {"id": v["id"], "state": v["state"], "origin": v["origin"], "created_at": v["created_at"], "decided_at": v["decided_at"]}
    if text:
        d["text"] = _text(v["blob"])
    return d


def item(user_id: int, item_id: int) -> dict:
    r = db.q1("SELECT * FROM offline_items WHERE id=? AND user_id=?", (item_id, user_id))
    if not r:
        raise HTTPException(404, "That page isn't in your offline library.")
    versions = db.q("SELECT * FROM offline_versions WHERE item_id=? ORDER BY state='current' DESC, state='pending' DESC, "
                    "COALESCE(decided_at, created_at) DESC, id DESC", (item_id,))
    return {**item_row(r), "text": _saved(r)["text"], "versions": [_version(v) for v in versions]}


def item_row(r) -> dict:
    return {"id": r["id"], "url": r["url"], "source_id": r["source_id"], "source": r["source_name"], "label": r["label"],
            "chapter": r["chapter"], "ok": bool(r["ok"]), "checked_at": r["checked_at"], "note": r["note"]}


def version(user_id: int, version_id: int) -> dict:
    v = db.q1("SELECT * FROM offline_versions WHERE id=? AND user_id=?", (version_id, user_id))
    if not v:
        raise HTTPException(404, "That version is no longer kept.")
    return _version(v, text=True)


def updates(user_id: int, limit: int = 200) -> dict:
    n = db.q1("SELECT COUNT(*) n FROM offline_versions WHERE user_id=? AND state='pending'", (user_id,))["n"]
    rows = db.q("SELECT v.id AS version_id, v.created_at AS found_at, i.* FROM offline_versions v JOIN offline_items i ON i.id=v.item_id "
                "WHERE v.user_id=? AND v.state='pending' ORDER BY i.id LIMIT ?", (user_id, limit))
    return {"total": n, "items": [{**item_row(r), "version_id": r["version_id"], "found_at": r["found_at"]} for r in rows]}


def history(user_id: int, limit: int = 200) -> list[dict]:
    return [{"id": r["id"], "item_id": r["item_id"], "action": r["action"], "label": r["label"], "at": r["at"]}
            for r in db.q("SELECT * FROM offline_log WHERE user_id=? ORDER BY id DESC LIMIT ?", (user_id, limit))]


def used_bytes(user_id: int) -> int:
    return db.q1("SELECT COALESCE(SUM(size),0) n FROM offline_blobs WHERE hash IN "
                 "(SELECT blob FROM offline_versions WHERE user_id=?)", (user_id,))["n"]


# ---------------------------------------------------------------- packs
def pack(user_id: int, pack_id: int) -> dict:
    r = db.q1("SELECT * FROM offline_packs WHERE id=? AND user_id=?", (pack_id, user_id))
    if not r:
        raise HTTPException(404, "That download isn't in your offline library.")
    return pack_row(r)


def pack_row(r) -> dict:
    return {**{k: r[k] for k in r.keys() if k != "options"}, "options": json.loads(r["options"]), "auto": bool(r["auto"])}


def set_pack(pack_id: int, **fields) -> None:
    fields["updated_at"] = time.time()
    db.ex(f"UPDATE offline_packs SET {', '.join(f'{k}=?' for k in fields)} WHERE id=?", (*fields.values(), pack_id))


def link(pack_id: int, item_ids) -> None:
    with db.tx() as c:
        if c.execute("SELECT 1 FROM offline_packs WHERE id=?", (pack_id,)).fetchone():     # it may just have been removed
            c.executemany("INSERT OR IGNORE INTO offline_links(pack_id,item_id) VALUES(?,?)", [(pack_id, i) for i in item_ids])


def unlink(user_id: int, pack_id: int, keep_urls: set[str] | None = None) -> None:
    """Let go of a pack's pages (or those not in keep_urls), and delete the ones no other pack uses."""
    with db.tx() as c:
        rows = c.execute("SELECT i.id, i.url FROM offline_links l JOIN offline_items i ON i.id=l.item_id WHERE l.pack_id=?",
                         (pack_id,)).fetchall()
        gone = [r["id"] for r in rows if keep_urls is None or r["url"] not in keep_urls]
        c.executemany("DELETE FROM offline_links WHERE pack_id=? AND item_id=?", [(pack_id, i) for i in gone])
        c.execute("DELETE FROM offline_items WHERE user_id=? AND id NOT IN (SELECT item_id FROM offline_links)", (user_id,))
        c.execute("DELETE FROM offline_versions WHERE user_id=? AND item_id NOT IN (SELECT id FROM offline_items)", (user_id,))
        _sweep(c)


def delete_pages(user_id: int, pack_id: int, ids: list[int], whole: str = "") -> dict:
    """Delete some of a pack's pages and remember it, so they aren't downloaded again (options.deleted: their addresses).

    whole: a source to leave out altogether. Returns {deleted, gone: the pack had nothing left and was removed}.
    """
    p, pick = pack(user_id, pack_id), set(ids)
    mine = db.q("SELECT i.id, i.url, i.source_id FROM offline_links l JOIN offline_items i ON i.id=l.item_id WHERE l.pack_id=?", (pack_id,))
    out, left = [r for r in mine if r["id"] in pick], [r for r in mine if r["id"] not in pick]
    if not out and not whole:
        return {"deleted": 0, "gone": False}
    has, bible = {r["source_id"] for r in left}, p["kind"] == "bible"
    srcs = [s for s in p["options"]["sources"] if s != whole and (p["status"] != "ready" or s in has)]
    if not (left if bible else srcs):
        remove_pack(user_id, pack_id)
        return {"deleted": len(out), "gone": True}
    urls = [r["url"] for r in out if bible or r["source_id"] in srcs]
    options = {**p["options"], "sources": srcs, "deleted": list(dict.fromkeys([*p["options"].get("deleted", []), *urls]))}
    set_pack(pack_id, options=json.dumps(options), total=max(0, p["total"] - len(out)))
    unlink(user_id, pack_id, {r["url"] for r in left})
    with db.tx() as c:
        _log(c, user_id, "removed", f"{title(p)}: {len(out)} page{'' if len(out) == 1 else 's'}")
    return {"deleted": len(out), "gone": False}


def remove_pack(user_id: int, pack_id: int) -> dict:
    p = pack(user_id, pack_id)
    db.ex("DELETE FROM offline_packs WHERE id=?", (pack_id,))
    unlink(user_id, pack_id)
    with db.tx() as c:
        _log(c, user_id, "removed", title(p))
    return p


def title(p: dict) -> str:
    if p["kind"] == "bible":
        from .open_bibles import FILES
        return f"Whole Bible – {FILES[p['key']][1]}" if p["key"] in FILES else p["key"]
    ch = p["options"].get("chapters") or []
    return p["key"] + (f" (chapters {ranges(ch)})" if ch else "")


def ranges(ns: list[int]) -> str:
    out: list[list[int]] = []
    for n in sorted(ns):
        if out and n == out[-1][1] + 1:
            out[-1][1] = n
        else:
            out.append([n, n])
    return ", ".join(str(a) if a == b else f"{a}–{b}" for a, b in out)


def delete_user(c, user_id: int) -> None:
    c.execute("DELETE FROM offline_links WHERE pack_id IN (SELECT id FROM offline_packs WHERE user_id=?)", (user_id,))
    for t in ("offline_packs", "offline_items", "offline_versions", "offline_log"):
        c.execute(f"DELETE FROM {t} WHERE user_id=?", (user_id,))
    _sweep(c)
