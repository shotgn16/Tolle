"""Following a conversation: what a follow-up is about, and what the AI is reminded of."""
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("TOLLE_DATA_DIR", tempfile.mkdtemp(prefix="tolle-thread-"))
sys.path.insert(0, str(ROOT / "tolle" / "app"))

from server.core import settings, sources, thread, trail  # noqa: E402

JOB = {"q": "I’m anxious about my job", "a": "## Short answer\n\nGod cares for you.\n\n## What the Bible says\n\nLong part.", "refs": ["Philippians 4:6-7", "Colossians 3:22-24"]}
NIGHT = {"q": "What about at night?", "a": "He gives sleep.", "refs": ["Psalm 4:8"]}


def names(refs):
    return [r["display"] for r in refs]


def explore(question, turns, monkeypatch):
    monkeypatch.setattr(sources, "read", lambda *a, **k: {"ok": False, "text": "", "origin": "none", "at": None})
    b = thread.follow(question, turns)
    return trail.explore(None, question, settings.DEFAULT_SOURCES, "web", fixed=b["named"], about=b["about"], carried=b["refs"])


def test_what_a_follow_up_is_about():
    assert thread.follow("Can you explain that more?", [])["about"] == ""
    assert thread.follow("What about at night?", [JOB])["about"] == JOB["q"]
    assert thread.follow("Can you explain that more?", [JOB, NIGHT])["about"] == f"{NIGHT['q']} {JOB['q']}"      # back to where it began
    assert names(thread.follow("Why?", [JOB])["refs"]) == JOB["refs"]
    assert thread.follow("How should a church choose elders today?", [JOB]) == {"about": "", "refs": [], "named": []}


def test_verse_numbers_mean_the_passage_before():
    turns = [{"q": "What does Romans 8:28 mean?", "a": "x", "refs": ["Romans 8:28", "Genesis 50:20"]}]
    assert names(thread.follow("And what does verse 29 say?", turns)["named"]) == ["Romans 8:29"]
    assert names(thread.follow("Explain verses 31 to 35", turns)["named"]) == ["Romans 8:31-35"]


def test_lookups_carry_the_subject_on(monkeypatch):
    way = explore("Can you explain that more?", [JOB], monkeypatch)
    assert way["topics"][:2] == ["anxiety", "work"] and {"Philippians 4:6-7", "Colossians 3:22-24"} <= set(names(way["refs"]))
    way = explore("What about forgiving them?", [JOB], monkeypatch)
    assert way["topics"][0] == "forgiveness" and "anxiety" in way["topics"] and {"Colossians 3:13", "Matthew 18:21-35"} <= set(names(way["refs"]))
    assert "anxiety" not in explore("How should a church choose elders today?", [JOB], monkeypatch)["topics"]
    assert explore("I want to die", [JOB], monkeypatch)["topics"] == ["hope", "comfort"]


def test_recall_keeps_the_gist_within_its_room():
    text = thread.recall([JOB, NIGHT], 2400)
    assert "ANSWER, in short: God cares for you." in text and "Long part" not in text and text.endswith("ANSWER: He gives sleep.")
    long = [{"q": "q" * 900, "a": "word " * 3000, "refs": []}] * 9
    assert len(thread.recall(long, 2400)) < 2500 and len(thread.recall(long, 12000)) < 12200
