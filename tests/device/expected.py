"""Prompts and reference parsing from the server code, for comparing with the on-device engine.

    python3 tests/device/expected.py > expected.json
"""
import json
import os
import sys
import tempfile
from pathlib import Path

APP = Path(__file__).resolve().parents[2] / "tolle" / "app"
os.environ.setdefault("TOLLE_DATA_DIR", tempfile.mkdtemp(prefix="tolle-parity-"))
sys.path.insert(0, str(APP))

from server import features  # noqa: E402

features.load()
from server.core.ai import prompts as core  # noqa: E402
from server.core.bible import parse_refs, template_vars  # noqa: E402
from server.features.ask import prompts as ask_prompts  # noqa: E402
from server.features.builder import prompts as builder  # noqa: E402
from server.features.calling import prompts as calling  # noqa: E402
from server.features.insights import prompts as insights  # noqa: E402
from server.features.library import prompts as library  # noqa: E402
from server.features.research import prompts as research  # noqa: E402

REF_TEXTS = ["John 3:16-18; Rom 8", "1 Cor 13:4-7 and Ps 23", "Gen 1-2, Rev 21:1", "song of songs 2:4 jn 1:1",
             "Jude 3 and 3 John 2", "Matthew 5:3–12; Mk. 1:15", "no references here"]
BUILDER = {"audience": "youth", "size": "8", "duration": "45", "sessions": 2, "passages": "Luke 15",
           "theme": "grace", "notes": "new believers", "format": "", "level": "study"}

from server.core import my_files, settings as core_settings, source_parsers, sources as core_sources  # noqa: E402

PAGES = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "source_pages.json").read_text())
parsed = {k: source_parsers.PARSERS[k.split("_")[0]](v) for k, v in PAGES.items()}
mixed = parsed["studylight"] + parsed["biblehub"] + parsed["catena"]

from server.core import offline as core_offline, open_bibles, robots  # noqa: E402
from server.core import db as core_db  # noqa: E402
from server.features.offline import catalogue  # noqa: E402

core_db.init()
OFF = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "offline.json").read_text())
OFF_PLANS = [("book", "Jude", {"sources": ["bible_text", "studylight", "bst_mhc", "bibleproject"]}, []),
             ("book", "Ruth", {"sources": ["bible_text", "catena", "enduring_word"], "chapters": [2, 4], "translation": "kjv"}, [4]),
             ("book", "Jude", {"sources": ["fub_clarke", "fub_kd", "fub_xref", "fub_words"]}, []), ("topic", "grace", {"sources": ["easton"]}, []), ("bible", "web", {}, [])]

_FILL = "Some words about other things, to fill the page with ordinary text that mentions nothing. " * 9
MINE = [("\n".join([_FILL, "On John 3:16 – God’s love is for the world.", _FILL, "Compare Romans 8:1-4 and 1 John 4.", _FILL, "John 3:1-8 is about new birth.", _FILL]), ref, topics)
        for ref, topics in (("John 3:16-17", None), ("Romans 8", None), ("Genesis 1", ["birth"]), ("Genesis 1", None))]
FREE_USE = json.loads((Path(__file__).resolve().parents[1] / "fixtures" / "free_use.json").read_text())

from server.core import thread, trail  # noqa: E402

_J = {"q": "I’m anxious about my job", "a": "## Short\n\nGod cares.\nFor you.\n\n## More\n\nLong " + "part " * 900, "refs": ["Philippians 4:6-7", "Psalm 55:22"]}
_R = {"q": "What does Romans 8:28 mean?", "a": "All things…", "refs": ["Romans 8:28"]}
THREADS = [[q, t] for q in ["What about at night?", "Can you explain that more?", "Explain verses 31 to 35", "How should a church choose elders today?", "And Romans 5:8?", "Why did he say it’s so?", "I want to die"] for t in [[], [_J], [_J, _R], [_J, {**_R, "q": "Why?"}, _J, _R, _J, _J, _R, _J]]]

TRAIL = ["What does the Bible say about anxiety in my life?", "I’m anxious about my job", "Why did Jesus speak in parables?", "Who was Moses’s wife?",
         "holy spirit", "What does Romans 8:28 mean?", "I want to die", "Was David afraid in Psalm 56?", "the restaurants since Tuesday", "", "work and rest"]
TOPIC_PAGE = "<body><style>x</style><h3><a>Philippians 4:6-7</a> ESV / <b>3,057</b> helpful votes</h3><p>Words</p><h3><a>1 Peter 5:7</a> ESV / <b>9</b> helpful votes</h3></body>"
RANKED = [[["Romans 8:28", 3], ["John 3:16", 2.5]], [["Romans 8:1", 1.2], ["Luke 2", 9], ["Psalm 23:4", 0.3]], [["John 3:16-18", 2.5], ["Acts 2:1", 1]]]
_groups = [[(parse_refs(r)[0], p) for r, p in g] for g in RANKED]
SHARED_IN = [{"kind": k, "ok": True, "text": "word " * n, "sections": [], "weight": w} for k, n, w in
             [("text", 90, 1), ("text", 700, 1), ("related", 200, 1), ("commentary", 2000, 2), ("commentaries", 900, 4), ("dictionary", 300, 0.75), ("crossrefs", 50, 0.75),
              ("pastoral", 800, 1), ("context", 800, 0.5), ("historical", 800, 1), ("other", 800, 1)]]


def _shared(rows, budget):
    rows = [dict(r) for r in rows]
    core_sources.share(rows, budget)
    return [r["text"] for r in rows]


out = {
    "offline": {
        **OFF,
        "robot_answers": [robots.allowed(robots.parse(t), u) for t, u, _ in OFF["robots"]],
        "plans": [[k, key, o, f, [[s["id"], u, label, n] for s, u, label, n in catalogue.plan(1, k, key, o, f)]] for k, key, o, f in OFF_PLANS],
        "fingerprints": [[t, p, core_offline.fingerprint(t, p)] for t, p in
                         [(PAGES["studylight"], "studylight"), (PAGES["catena"], "catena"), ("John 3:16 For  God\nJohn 3:17 so", ""), ("Plain text\n\n  here", "")]],
    },
    "system": core.system_base("Baptist"),
    "passage": research.passage_study("John 3:16, Romans 8", "love", "deep", "SRC", "sermon", "short"),
    "passage_plain": research.passage_study("Psalm 23", "", "intro", "SRC"),
    "insight": insights.insight("life", "work and rest", "study", "SRC"),
    "builder": builder.builder(BUILDER, "SRC"),
    "ask": ask_prompts.ask("Why did Jesus weep?", "quick", ["John 11:35"], "SRC"),
    "ask_follow": ask_prompts.ask("And Lazarus?", "thorough", [], "SRC", "QUESTION: Why did Jesus weep?"),
    "notes": library.notes_analysis("My notes", "Some notes", ["John 1"], "SRC", "preach"),
    "calling_system": calling.calling_system("Anglican"),
    "calling_opening": calling.calling_opening("I feel drawn to teaching"),
    "refs": {t: parse_refs(t) for t in REF_TEXTS},
    "template": template_vars(parse_refs("1 John 4:7-12")[0], "kjv"),
    "builder_params": BUILDER,
    "mine": [[text, refs, topics, list(my_files.find(text, parse_refs(refs), topics))] for text, refs, topics in MINE],
    "free_use": [[raw, ref, exact, text, source_parsers.only_verses(text, next(iter(parse_refs(ref)), None), exact)]
                 for raw, ref, exact in FREE_USE for text in [core_sources._extract_free_use(json.dumps(raw))]],
    "trail": [[q, trail.lookups(q), [t[0] for t in trail.themes(q)]] for q in TRAIL],
    "threads": [[q, t, thread.follow(q, t), thread.recall(t, 2400), thread.recall(t, 12000)] for q, t in THREADS],
    "topic_page": [TOPIC_PAGE, core_sources._extract_topics(TOPIC_PAGE)],
    "ranked": [RANKED, [r["display"] for r in trail.rank(_groups)], [r["display"] for r in trail.choose_related(trail.rank(_groups), trail.rank(_groups)[:2], 2)]],
    "shared": [SHARED_IN, _shared(SHARED_IN, 9000)],
    "ask_related": ask_prompts.ask("Why worry?", "quick", ["Matthew 6:25-34"], "SRC", "", ["Psalm 55:22"]),
    "pages": PAGES,
    "parsed": parsed,
    "picked": source_parsers.pick(mixed, 3000),
    "plan": [[s["id"], u, label] for s, u, label in core_sources.plan(
        parse_refs("Song of Solomon 2:4; 1 Corinthians 13:4"), core_settings.DEFAULT_SOURCES, "web", ["love", "work and rest"])],
    "citations": [list(source_parsers._citation(c)) for c in [
        'Clarke, Adam. "Commentary on John 3:16". "The Adam Clarke Commentary". 1832.',
        'Exell, Joseph S. "Commentary on "John 3:16". The Biblical Illustrator. 1905-1909. New York.',
        'Haydock, George Leo. "Commentary on John 3". "George Haydock\'s Catholic Bible Commentary". 1859.']],
}
print(json.dumps(out, ensure_ascii=False))
