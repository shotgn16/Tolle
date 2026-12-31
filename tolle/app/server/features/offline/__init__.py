"""Offline library: keep study material on this server (or, in the phone app, on the phone).

Books you study often are saved by themselves; everything else you choose. Studies and the Bible reader use
the saved copy first and say so. When a site's text differs from the saved one, the owner decides.

    core/offline.py    the encrypted store, and the rule that nothing is replaced without a decision
    catalogue.py       what can be downloaded, how big it is, what you study often
    worker.py          downloads and checks, in the background
"""
import json
import time

from fastapi import APIRouter, Body, Depends, HTTPException

from ...core import db, offline, settings, sources
from ...core.auth import User, current_user
from ...core.bible import BOOKS, normalise_book
from ...core.open_bibles import FILES
from .. import Feature
from . import catalogue, worker

router = APIRouter(prefix="/api/offline", tags=["offline"])


def _pack_out(p: dict, counts: dict) -> dict:
    n = counts.get(p["id"], {"done": 0, "missing": 0, "bytes": 0, "pending": 0, "checked": 0})
    return {"id": p["id"], "kind": p["kind"], "key": p["key"], "title": offline.title(p), "options": {k: v for k, v in p["options"].items() if k != "deleted"},
            "deleted": len(p["options"].get("deleted", [])), "auto": p["auto"],
            "status": "checking" if p["status"] == "ready" and p["check_started"] else p["status"],
            "message": p["message"], "doing": worker.now_doing.get(p["id"], ""), "total": max(p["total"], n["done"]), "skipped": p["skipped"],
            "check_every": p["check_every"], "checked_at": p["checked_at"], "created_at": p["created_at"], **n}


def _counts(user_id: int) -> dict[int, dict]:
    return {r["pack_id"]: {k: r[k] or 0 for k in ("done", "missing", "bytes", "pending", "checked")} for r in db.q(
        "SELECT l.pack_id, COUNT(*) done, SUM(i.ok=0) missing, SUM(b.size) bytes, SUM(i.checked_at>=k.check_started) checked, "
        "SUM(EXISTS(SELECT 1 FROM offline_versions w WHERE w.item_id=i.id AND w.state='pending')) pending "
        "FROM offline_links l JOIN offline_packs k ON k.id=l.pack_id JOIN offline_items i ON i.id=l.item_id "
        "LEFT JOIN offline_versions v ON v.id=i.current LEFT JOIN offline_blobs b ON b.hash=v.blob WHERE k.user_id=? GROUP BY l.pack_id",
        (user_id,))}


@router.get("")
def overview(user: User = Depends(current_user)):
    counts = _counts(user.id)
    packs = [_pack_out(offline.pack_row(r), counts) for r in
             db.q("SELECT * FROM offline_packs WHERE user_id=? ORDER BY created_at DESC, id DESC", (user.id,))]
    new = {s["id"]: s["name"] for r in db.q("SELECT * FROM offline_packs WHERE user_id=?", (user.id,))
           for s in catalogue.new_sources(user.id, offline.pack_row(r))}
    ask = settings.get(user.id, "offline.auto") != "off"
    return {"packs": packs, "new_sources": list(new.values()), "suggestions": catalogue.often(user.id) if ask else [], "pending": offline.updates(user.id, 0)["total"],
            "bytes": offline.used_bytes(user.id), "limit": float(settings.get(user.id, "offline.max_mb") or 0) * 1e6}


@router.get("/browse")
def browse(user: User = Depends(current_user)):
    """Everything there is to choose from."""
    used = catalogue.activity(user.id)
    packs = {(r["kind"], r["key"]): r["id"] for r in db.q("SELECT id, kind, key FROM offline_packs WHERE user_id=?", (user.id,))}
    return {"books": [{"name": n, "chapters": c, "times": used.get(n, {}).get("times", 0), "pack": packs.get(("book", n))} for n, _, c, _ in BOOKS],
            "bibles": [{**b, "pack": packs.get(("bible", b["id"]))} for b in catalogue.bibles()],
            "topics": [{"word": t, "pack": packs.get(("topic", t.lower()))} for t in catalogue.topics(user.id)],
            "translation": settings.get(user.id, "bible.translation")}


def _key(kind: str, key: str) -> str:
    key = str(key or "").strip()
    if kind == "book" and normalise_book(key):
        return normalise_book(key)
    if kind == "bible" and key in FILES:
        return key
    if kind == "topic":
        tv = sources.topic_vars(key)
        if tv:
            return tv["topic"]
        raise HTTPException(400, "Dictionaries are looked up by one or two words, such as “grace”.")
    raise HTTPException(400, "Choose a book of the Bible, a word or a translation.")


def _chapters(values) -> list[int]:
    try:
        return sorted({int(v) for v in values or [] if int(v) > 0})
    except (TypeError, ValueError):
        raise HTTPException(400, "Chapters must be numbers.")


@router.get("/contents")
def contents(kind: str, key: str, chapters: str = "", translation: str = "", user: User = Depends(current_user)):
    return catalogue.contents(user.id, kind, _key(kind, key), _chapters([c for c in chapters.split(",") if c]),
                              translation or settings.get(user.id, "bible.translation"))


@router.post("/packs")
def pack_add(body: dict = Body(...), user: User = Depends(current_user)):
    kind = body.get("kind") or "book"
    key = _key(kind, body.get("key"))
    options = {"chapters": _chapters(body.get("chapters")) if kind == "book" else [],
               "sources": [str(s) for s in body.get("sources") or catalogue.default_sources(user.id, kind)] if kind != "bible" else [],
               "translation": body.get("translation") or settings.get(user.id, "bible.translation"), "known": catalogue.source_ids(user.id)}
    if not catalogue.plan(user.id, kind, key, options):
        raise HTTPException(400, "Nothing to download with those choices. Tick at least one source.")
    if kind == "book":
        no = [b for b in settings.get(user.id, "offline.dismissed") or [] if b != key]
        settings.set_many(user.id, {"offline.dismissed": no})
    return {"id": worker.add_pack(user.id, kind, key, options)}


@router.post("/new-sources")
def add_new_sources(body: dict = Body(...), user: User = Depends(current_user)):
    """Add sources that came later to every download, or (add: false) leave them out and stop mentioning them."""
    for r in db.q("SELECT * FROM offline_packs WHERE user_id=?", (user.id,)):
        p = offline.pack_row(r)
        new = catalogue.new_sources(user.id, p)
        if not new:
            continue
        options = {**p["options"], "known": catalogue.source_ids(user.id)}
        if body.get("add") is True:
            options["sources"] = [*options["sources"], *(s["id"] for s in new)]
            worker.add_pack(user.id, p["kind"], p["key"], options)
        else:
            offline.set_pack(p["id"], options=json.dumps(options))
    return {"ok": True}


@router.patch("/packs/{pid}")
def pack_change(pid: int, body: dict = Body(...), user: User = Depends(current_user)):
    p = offline.pack(user.id, pid)
    action = body.get("action")
    if action == "pause":
        offline.set_pack(pid, **({"check_started": None} if p["status"] == "ready" else {"status": "paused"}), message="")
    elif action == "resume":
        offline.set_pack(pid, status="queued", message="", retry_at=None)
    elif action == "check":
        if p["status"] != "ready":
            raise HTTPException(409, "Wait for the download to finish first.")
        offline.set_pack(pid, check_started=time.time(), retry_at=None)
    if body.get("check_every") in ("", "never", "monthly", "quarterly"):
        offline.set_pack(pid, check_every=body["check_every"])
    worker.wake()
    return {"ok": True}


@router.delete("/packs/{pid}")
def pack_remove(pid: int, user: User = Depends(current_user)):
    p = offline.remove_pack(user.id, pid)
    if p["kind"] == "book":
        dismiss({"book": p["key"]}, user)         # removed on purpose: don't bring it back by itself
    return {"ok": True}


@router.post("/packs/{pid}/delete-pages")
def pack_delete_pages(pid: int, body: dict = Body(...), user: User = Depends(current_user)):
    """{"items": [ids]}, or {"all": true, "source": "", "chapter": 0} for every page that matches."""
    p, source, chapter = offline.pack(user.id, pid), str(body.get("source") or ""), int(body.get("chapter") or 0)
    if body.get("all"):
        ids = [r["id"] for r in db.q("SELECT i.id FROM offline_links l JOIN offline_items i ON i.id=l.item_id WHERE l.pack_id=? "
                                     "AND (?='' OR i.source_id=?) AND (?=0 OR i.chapter=?)", (pid, source, source, chapter, chapter))]
    else:
        ids = [int(i) for i in body.get("items") or []]
    if not ids:
        raise HTTPException(400, "Choose which pages to delete.")
    out = offline.delete_pages(user.id, pid, ids, source if body.get("all") and not chapter else "")
    if out["gone"] and p["kind"] == "book":
        dismiss({"book": p["key"]}, user)
    worker.wake()
    return out


@router.post("/packs/{pid}/bring-back")
def pack_bring_back(pid: int, user: User = Depends(current_user)):
    p = offline.pack(user.id, pid)
    offline.set_pack(pid, options=json.dumps({**p["options"], "deleted": []}), status="queued", message="", retry_at=None, check_started=None)
    worker.wake()
    return {"ok": True}


@router.post("/dismiss")
def dismiss(body: dict = Body(...), user: User = Depends(current_user)):
    old = settings.get(user.id, "offline.dismissed") or []
    settings.set_many(user.id, {"offline.dismissed": sorted({*old, str(body.get("book"))})})
    return {"ok": True}


@router.get("/packs/{pid}")
def pack_items(pid: int, source: str = "", chapter: int = 0, page: int = 0, user: User = Depends(current_user)):
    """One pack: its pages by source and chapter, 100 at a time."""
    p = offline.pack(user.id, pid)
    base = "FROM offline_links l JOIN offline_items i ON i.id=l.item_id WHERE l.pack_id=?"
    where, args = base, [pid]
    if source:
        where, args = where + " AND i.source_id=?", args + [source]
    if chapter:
        where, args = where + " AND i.chapter=?", args + [chapter]
    rows = db.q(f"SELECT i.*, EXISTS(SELECT 1 FROM offline_versions w WHERE w.item_id=i.id AND w.state='pending') pending, "
                f"(SELECT COUNT(*) FROM offline_versions w WHERE w.item_id=i.id AND w.state='previous') earlier {where} "
                "ORDER BY i.id LIMIT 100 OFFSET ?", (*args, page * 100))
    return {"pack": _pack_out(p, _counts(user.id)), "count": db.q1(f"SELECT COUNT(*) n {where}", args)["n"],
            "sources": [dict(r) for r in db.q(f"SELECT i.source_id id, i.source_name name, COUNT(*) pages, SUM(i.ok=0) missing {base} "
                                              "GROUP BY i.source_id ORDER BY MIN(i.id)", (pid,))],
            "chapters": [r["chapter"] for r in db.q(f"SELECT DISTINCT i.chapter {base} AND i.chapter>0 ORDER BY i.chapter", (pid,))]
            if p["kind"] == "book" else [],
            "items": [{**offline.item_row(r), "pending": bool(r["pending"]), "earlier": r["earlier"]} for r in rows]}


# ---------------------------------------------------------------- one page
@router.get("/items/{iid}")
def item_get(iid: int, user: User = Depends(current_user)):
    return offline.item(user.id, iid)


@router.put("/items/{iid}")
def item_edit(iid: int, body: dict = Body(...), user: User = Depends(current_user)):
    offline.edit(user.id, iid, body.get("text"))
    return {"ok": True}


@router.post("/items/{iid}/check")
def item_check(iid: int, user: User = Depends(current_user)):
    return {"result": worker.check_item(user.id, iid)}


@router.post("/items/{iid}/restore")
def item_restore(iid: int, body: dict = Body(...), user: User = Depends(current_user)):
    offline.restore(user.id, iid, int(body.get("version") or 0))
    return {"ok": True}


@router.get("/versions/{vid}")
def version_get(vid: int, user: User = Depends(current_user)):
    return offline.version(user.id, vid)


# ---------------------------------------------------------------- changes found online
@router.get("/updates")
def updates_get(user: User = Depends(current_user)):
    return offline.updates(user.id)


@router.post("/updates")
def updates_decide(body: dict = Body(...), user: User = Depends(current_user)):
    """{"accept": true|false, "versions": [ids]} or {"accept": …, "all": true}"""
    if "accept" not in body or not (body.get("all") or body.get("versions")):
        raise HTTPException(400, "Choose which changes, and whether to use them.")
    ids = None if body.get("all") else [int(v) for v in body["versions"]]
    return {"decided": offline.decide(user.id, ids, body["accept"] is True)}


@router.get("/history")
def history_get(user: User = Depends(current_user)):
    return offline.history(user.id)


FEATURE = Feature(
    id="offline",
    name="Offline library",
    description="Keep Bible text, commentaries and dictionaries for use without a connection",
    router=router,
    settings=offline.DEFAULTS,
    ticks=[worker.tick],
    summary=lambda user_id: {"offline": {"pending": offline.updates(user_id, 0)["total"]}},
    delete_user=offline.delete_user,
)
