"""Following a topic: from a question to the words to look up, the passages they name, and related ones."""
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("TOLLE_DATA_DIR", tempfile.mkdtemp(prefix="tolle-trail-"))
sys.path.insert(0, str(ROOT / "tolle" / "app"))

from server.core import settings, sources, trail  # noqa: E402
from server.core.bible import parse_refs  # noqa: E402

TOPIC_PAGE = """<html><body><script>var a = "Genesis 1:1";</script><h1>What does the Bible say about Anxiety?</h1>
<div><h3><a>Philippians 4:6-7</a> ESV / <span>3,057</span> helpful votes</h3><p>COPYRIGHT WORDS of the verse</p></div>
<div><h3><a>1 Peter 5:7</a> ESV / <span>2,900</span> helpful votes</h3><p>COPYRIGHT WORDS, as in Psalm 55:22</p></div></body></html>"""


def test_every_theme_has_real_passages():
    for name, _, _, refs in trail.THEMES:
        assert len(parse_refs(refs)) == 5, name


def test_words_to_look_up():
    assert trail.lookups("What does the Bible say about anxiety in my life?") == ["anxiety", "care"]
    assert trail.lookups("I’m anxious about my job")[:2] == ["anxiety", "work"]
    assert trail.lookups("Why did Jesus speak in parables?") == ["parable"]
    assert trail.lookups("Who was Moses?") == ["moses"]
    assert trail.lookups("What does Romans 8:28 mean?") == []
    assert trail.lookups("since the restaurant") == ["restaurant"]      # not "sin", not "rest"


def test_someone_in_danger_is_led_to_comfort():
    for q in ("I want to die", "what does the bible say about suicide", "I keep thinking of ending it all"):
        assert trail.lookups(q) == ["hope", "comfort"] and [t[0] for t in trail.themes(q)] == ["depression"]


def test_topic_page_keeps_references_not_the_verses():
    text = sources._extract_topics(TOPIC_PAGE)
    assert text.splitlines()[1:] == ["Philippians 4:6-7 (3,057 votes)", "1 Peter 5:7 (2,900 votes)"]
    assert sources._extract_topics("<p>No results</p>") == ""


def test_following_a_topic(monkeypatch):
    asked = []

    def read(url, user_id=None, ref=None, chapter_url=None):
        asked.append(url)
        text = ""
        if "openbible.info/topics/anxiety" in url:
            text = sources._extract_topics(TOPIC_PAGE)
        elif "naves-topical-bible/anxiety" in url:
            text = "Anxiety See CARE ; and a few more words"
        elif "naves-topical-bible/care" in url:
            text = "Care WORLDLY: Romans 8:5; Romans 8:6; Romans 8:7; Romans 8:8; Psalm 37:5; Philippians 4:6. See CARNAL MINDEDNESS"
        elif "cross-reference" in url or "open-cross-ref" in url:
            text = "[6] Proverbs 16:3; Luke 12:22-29\n[7] John 14:27"
        return {"ok": bool(text), "text": text, "origin": "online", "at": None}
    monkeypatch.setattr(sources, "read", read)
    way = trail.explore(None, "Asking about anxiety", settings.DEFAULT_SOURCES, "web", most=3, more=4)
    assert way["topics"] == ["anxiety", "care"]
    names = [r["display"] for r in way["refs"]]
    assert names[:2] == ["Philippians 4:6-7", "1 Peter 5:7"] and not any("carnal" in u for u in asked)
    assert any("naves-topical-bible/care" in u for u in asked)
    assert len(way["related"]) == 4 and not {r["display"] for r in way["related"]} & set(names)
    closed = trail.explore(None, "anxiety", settings.DEFAULT_SOURCES, "web", fixed=parse_refs("Ruth 1:1-5"), closed=True)
    assert [r["display"] for r in closed["refs"]] == ["Ruth 1:1-5"] and closed["related"]


def test_no_connection_still_finds_passages(monkeypatch):
    monkeypatch.setattr(sources, "read", lambda *a, **k: {"ok": False, "text": "", "origin": "none", "at": None})
    way = trail.explore(None, "How do I deal with anxiety?", settings.DEFAULT_SOURCES, "web")
    assert way["refs"][0]["display"] == "Philippians 4:6-7" and way["related"]


def test_the_bible_text_has_room_on_a_phone():
    def page(kind, n):
        return {"name": kind, "kind": kind, "ref": "x", "url": "u", "ok": True, "text": "y" * n, "sections": [], "weight": 1}
    got = [page("text", 400), page("text", 400), page("related", 1500)] + [page(k, 9000) for k in ("commentary", "crossrefs", "dictionary", "pastoral", "historical", "language", "context", "other")]
    sources.share(got, 9000)
    assert [len(r["text"]) for r in got[:3]] == [400, 400, 1500]
    assert sum(len(r["text"]) for r in got) < 9200 and sum(bool(r["text"]) for r in got) >= 7
