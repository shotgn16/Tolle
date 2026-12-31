"""Your own files as study material: the parts of your uploads that are about a passage or a word.

Files are read when they are uploaded (core/extract.py). For each study, their text is cut into pieces of a few
paragraphs, and the pieces that mention the passage (or the topic word) go to the AI with the other sources.
web/core/local/my-files.js is the phone app's copy of this module.
"""
import re

from . import db, settings, store
from .bible import BOOK_BY_NAME, parse_refs

PIECE = 700            # characters in a piece, before the line that ends it
MOST = 6000            # characters from one file


def pieces(text: str) -> list[str]:
    out, cur, size = [], [], 0
    for ln in (" ".join(x.split()) for x in text.split("\n")):
        if not ln:
            continue
        cur.append(ln)
        size += len(ln)
        if size >= PIECE:
            out.append("\n".join(cur))
            cur, size = [], 0
    if cur:
        out.append("\n".join(cur))
    return out


def _near(a: dict, b: dict) -> int:
    """0: another passage | 1: the same chapter, other verses | 2: the chapter | 3: the same verses"""
    if a["book"] != b["book"] or a["chapter"] > (b["chapter_end"] or b["chapter"]) or b["chapter"] > (a["chapter_end"] or a["chapter"]):
        return 0
    if not a["verse_start"] or not b["verse_start"] or a["chapter_end"] or b["chapter_end"]:
        return 2
    over = a["verse_start"] <= (b["verse_end"] or b["verse_start"]) and b["verse_start"] <= (a["verse_end"] or a["verse_start"])
    return 3 if over else 1


def find(text: str, refs: list[dict], topics: list[str] | None = None) -> tuple[str, list[str]]:
    """The parts of a text about these passages or words, in the order of the file, and which of them it mentions."""
    all_pieces = pieces(text)
    words = [(t, re.compile(rf"(?<![a-z]){re.escape(t.lower())}(?![a-z])")) for t in topics or [] if t.strip()]
    hits, about = [], {}
    for i, p in enumerate(all_pieces):
        score = 0
        if any(str(r["chapter"]) in p or BOOK_BY_NAME[r["book"]][2] == 1 for r in refs):
            for found in parse_refs(p, limit=60):
                for r in refs:
                    n = _near(r, found)
                    if n:
                        about[r["display"]] = True
                    score = max(score, n)
        for t, rx in words:
            if rx.search(p.lower()):
                about[t] = True
                score = max(score, 2)
        if score:
            hits.append((-score, i))
    keep, size = set(), 0
    for score, i in sorted(hits):
        for n in (i, i + 1) if score <= -2 else (i,):       # what follows usually explains it
            if n < len(all_pieces) and n not in keep and size + len(all_pieces[n]) <= MOST:
                keep.add(n)
                size += len(all_pieces[n])
    return "\n[…]\n".join(all_pieces[n] for n in sorted(keep)), list(about)


def gather(user_id: int, refs: list[dict], topics: list[str] | None = None, skip_study: int | None = None) -> list[dict]:
    """The same shape as the results of sources.gather."""
    if not settings.get(user_id, "sources.mine") or not (refs or topics):
        return []
    out = []
    for r in db.q("SELECT * FROM files WHERE user_id=? ORDER BY id", (user_id,)):
        if r["study_id"] == skip_study:
            continue
        f = store.file_dict(r)
        text, about = find(f["extracted"], refs[:8], topics)
        if text:
            out.append({"name": f["filename"], "kind": "mine", "ref": ", ".join(about), "url": f"#/study/{f['study_id']}", "ok": True,
                        "text": text, "sections": [], "origin": "mine", "saved_at": f["created_at"], "used": True, "weight": 1.5})
    return sorted(out, key=lambda x: -len(x["text"]))[:4]
