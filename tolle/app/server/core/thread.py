"""Following a conversation: what a follow-up such as "What about at night?" is about, and what the AI is reminded of.

A turn is {q: the question, a: the answer, refs: the passages studied for it}; the oldest comes first. It needs no AI,
so it works for models running on a phone. web/core/local/thread.js is the phone app's copy of this module.
"""
import re

from .bible import parse_refs

# Words that point back to something said before.
BACK = (r"\b(?:that|this|these|those|it|its|they|them|their|he|him|his|she|her|more|else|also|instead|again|another|other|earlier|above|"
        r"mentioned|both|same|(?:first|second|third|last|next) (?:one|point|passage|verse))\b"
        r"|^\W*(?:and|but|so|or|why|what about|how about|what if|really|ok|okay|yes|no|thanks|thank you)\b")
VERSES = r"\bverses? (\d{1,3})(?:\s*(?:-|–|to|and)\s*(\d{1,3}))?"


def leans(question: str) -> bool:
    """Whether a question can only be understood with the one before it."""
    low = (question or "").lower().replace("’", "'")
    return bool(re.search(BACK, low)) or len(re.findall(r"[a-z']+", low)) <= 4


def follow(question: str, turns: list[dict]) -> dict:
    """{about: the earlier questions it follows on from, refs: their passages, named: verses it means, as in "verse 5"}"""
    out = {"about": "", "refs": [], "named": []}
    if not turns:
        return out
    last = turns[-1]
    m = re.search(VERSES, (question or "").lower())
    if m and not parse_refs(question, limit=1):
        at = next(iter(parse_refs(last["q"], limit=1) or parse_refs("; ".join(last["refs"]), limit=1)), None)
        if at:
            out["named"] = parse_refs(f"{at['book']} {at['chapter']}:{m.group(1)}" + (f"-{m.group(2)}" if m.group(2) else ""), limit=1)
    if not leans(question) and not out["named"]:
        return out                                             # a new subject
    asked = []
    for t in reversed(turns):                                  # back to the question that started this subject
        asked.append(t["q"])
        if not leans(t["q"]):
            break
    out["about"] = " ".join(asked)
    out["refs"] = parse_refs("; ".join(last["refs"]), limit=6)
    return out


def _short(answer: str) -> str:
    """The direct answer that every answer starts with."""
    first = next((p for p in re.split(r"\n\s*\n", answer or "") if p.strip() and not p.strip().startswith("#")), "")
    return _cut(" ".join(first.split()), 400)


def _cut(text: str, room: int) -> str:
    return text if len(text) <= room else text[:room].rstrip() + "…"


def recall(turns: list[dict], room: int) -> str:
    """The conversation so far: the last answer as fully as fits, and the gist of those before it."""
    if not turns:
        return ""
    last = turns[-1]
    older = [f"QUESTION: {_cut(t['q'], 300)}\nANSWER, in short: {_short(t['a'])}" for t in turns[-6:-1]]
    while older and sum(map(len, older)) > room // 2:
        older.pop(0)
    left = room - sum(map(len, older)) - min(300, len(last["q"])) - 40
    return "\n\n".join([*older, f"QUESTION: {_cut(last['q'], 300)}\nANSWER: {_cut((last['a'] or '').strip(), left)}"])
