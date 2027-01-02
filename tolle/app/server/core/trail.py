"""Following a topic through Scripture: from a word in a question to the passages about it, and on to related ones.

    "I'm anxious about my job"  →  the words to look up (anxiety, care, work)
                                →  dictionaries and topical indexes for those words, and the passages they name
                                →  the passages most of them point to are studied with every source
                                →  the cross references of those lead to related passages, which are read too

It needs no AI, so it also works for models running on a phone; passages an AI suggests simply count as well.
web/core/local/trail.js is the phone app's copy of this module, and uses the same THEMES (shared.json).
"""
import re
from concurrent.futures import ThreadPoolExecutor

from . import source_parsers, sources
from .bible import BOOK_BY_NAME, BOOKS, REF_RE, parse_refs, template_vars

# (topic, other words dictionaries use for it, beginnings of words in a question, passages that speak to it)
THEMES = [
    ("anxiety", ["care"], "anxi worr stress panic overwhelm overthink nervous", "Philippians 4:6-7; 1 Peter 5:6-7; Matthew 6:25-34; Psalm 55:22; Isaiah 41:10"),
    ("fear", ["courage"], "fear afraid scared frighten terrif phobi coward courage brave", "Isaiah 41:10; 2 Timothy 1:7; Psalm 23:4; Joshua 1:9; 1 John 4:18"),
    ("depression", ["despair", "hope"], "depress despair hopeless suicid sad unhapp misera downcast numb. empty", "Psalm 42:5-11; 1 Kings 19:4-8; Psalm 34:17-18; Matthew 11:28-30; Lamentations 3:19-26"),
    ("grief", ["mourning", "comfort"], "grief griev mourn bereav funeral widow died lost. lose. losing. miscarr", "John 11:25-35; 1 Thessalonians 4:13-18; Psalm 34:18; Matthew 5:4; Revelation 21:4"),
    ("loneliness", ["fellowship"], "lonel alone isolat abandon", "Psalm 68:5-6; Deuteronomy 31:8; Hebrews 13:5; John 14:18; Psalm 25:16-18"),
    ("anger", ["wrath"], "anger angry rage furious temper resent bitter irritat", "Ephesians 4:26-32; James 1:19-20; Proverbs 15:1; Colossians 3:8; Psalm 37:8"),
    ("forgiveness", ["reconciliation"], "forgiv reconcil grudge betray apolog hurt", "Matthew 18:21-35; Ephesians 4:32; Colossians 3:13; Psalm 103:10-12; Genesis 50:15-21"),
    ("guilt", ["repentance", "conscience"], "guilt asham shame regret remorse repent conscience confess", "1 John 1:8-9; Psalm 51:1-12; Romans 8:1; Psalm 32:1-5; Hebrews 10:22"),
    ("temptation", ["sin"], "tempt addict habit porn lust alcohol drunk gambl relaps", "1 Corinthians 10:13; James 1:12-15; Hebrews 4:15-16; Galatians 5:16-24; Matthew 4:1-11"),
    ("suffering", ["affliction", "patience"], "suffer pain. painful trial hardship afflict tragedy evil", "Romans 8:18-28; James 1:2-4; 2 Corinthians 1:3-7; Job 1:20-22; 1 Peter 4:12-19"),
    ("healing", ["disease"], "heal sick ill illness disease cancer hospital disab chronic", "James 5:13-16; Psalm 103:1-5; Isaiah 53:4-5; 2 Corinthians 12:7-10; Mark 2:1-12"),
    ("peace", ["rest"], "peace calm rest. resting restless sleep insomnia tired exhaust burnout weary", "John 14:27; Matthew 11:28-30; Isaiah 26:3; Psalm 4:8; Mark 6:30-32"),
    ("patience", ["waiting"], "patien wait delay endur persever", "Psalm 27:13-14; Isaiah 40:28-31; Romans 5:3-5; James 5:7-11; Galatians 6:9"),
    ("faith", ["belief"], "faith trust doubt unbelie skeptic sceptic", "Hebrews 11:1-6; Mark 9:20-24; Romans 10:9-17; Proverbs 3:5-6; John 20:24-29"),
    ("hope", ["promise"], "hope promise future optimis", "Romans 15:13; Jeremiah 29:11-13; 1 Peter 1:3-9; Hebrews 6:17-19; Lamentations 3:21-24"),
    ("love", ["charity"], "love loving compassion kindness", "1 Corinthians 13:1-13; 1 John 4:7-21; John 13:34-35; Romans 5:6-8; Deuteronomy 6:4-5"),
    ("marriage", ["husband", "wife"], "marri husband wife wives spouse wedding engaged.", "Genesis 2:18-25; Ephesians 5:21-33; 1 Corinthians 7:1-16; Matthew 19:3-9; Colossians 3:18-19"),
    ("divorce", ["marriage"], "divorc separat remarr affair adulter unfaithful cheat", "Matthew 19:3-9; Malachi 2:13-16; 1 Corinthians 7:10-16; Mark 10:2-12; Hosea 3:1-3"),
    ("dating", ["marriage", "purity"], "dating girlfriend boyfriend singleness single. romance relationship sex sexual purity", "1 Thessalonians 4:3-8; 1 Corinthians 6:18-20; 2 Corinthians 6:14-18; 1 Corinthians 7:32-35; Genesis 2:18-25"),
    ("children", ["parents"], "child kids parent mother mum dad daughter famil teenag pregnan infertil barren", "Deuteronomy 6:4-9; Ephesians 6:1-4; Proverbs 22:6; Psalm 127:3-5; 1 Samuel 1:9-20"),
    ("friendship", ["friend"], "friend companion peer", "Proverbs 17:17; Ecclesiastes 4:9-12; John 15:12-15; Proverbs 27:5-10; 1 Samuel 18:1-4"),
    ("enemies", ["persecution"], "enem bully bullie persecut hate hatred revenge aveng abus oppress", "Matthew 5:38-48; Romans 12:14-21; Psalm 27:1-6; Luke 6:27-36; 1 Peter 2:19-23"),
    ("money", ["riches", "poverty"], "money debt financ wealth rich poor poverty greed salary wage afford bills tithe tithing giving generous", "1 Timothy 6:6-10; Matthew 6:19-24; Proverbs 22:7; 2 Corinthians 9:6-11; Hebrews 13:5"),
    ("work", ["labour", "diligence"], "work job career boss colleague unemploy redundan laz office business", "Colossians 3:22-24; Ecclesiastes 2:24-26; Proverbs 6:6-11; 2 Thessalonians 3:6-13; Genesis 2:15"),
    ("guidance", ["wisdom"], "guid decision decid choos choice direction discern wisdom wise.", "James 1:5-8; Proverbs 3:5-6; Romans 12:1-2; Psalm 32:8; Psalm 119:105"),
    ("calling", ["vocation"], "calling purpose vocation meaningless mission ministry", "Ephesians 2:10; Jeremiah 1:4-10; Romans 12:3-8; 1 Peter 2:9-10; Ecclesiastes 12:13-14"),
    ("identity", ["adoption"], "identity worth worthless esteem insecur confiden", "Genesis 1:26-28; Psalm 139:13-16; 1 John 3:1-3; 2 Corinthians 5:17; Ephesians 1:3-14"),
    ("pride", ["humility"], "pride proud humbl humility arrogan boast ego", "Philippians 2:3-11; James 4:6-10; Proverbs 16:18; Luke 18:9-14; Micah 6:8"),
    ("jealousy", ["envy", "contentment"], "jealous envy envious covet comparing content. contentment", "James 3:13-18; Exodus 20:17; Philippians 4:11-13; Proverbs 14:30; Genesis 37:3-11"),
    ("honesty", ["truth", "lying"], "honest lying liar lies. truth decei decept gossip slander", "Ephesians 4:25; Proverbs 12:22; Colossians 3:9-10; Exodus 20:16; James 3:5-12"),
    ("gratitude", ["thanksgiving"], "gratitude grateful thank", "1 Thessalonians 5:16-18; Psalm 100:1-5; Colossians 3:15-17; Luke 17:11-19; Psalm 107:1-9"),
    ("joy", ["gladness"], "joy happy happiness rejoic delight", "Philippians 4:4-9; Nehemiah 8:10; John 15:9-11; Psalm 16:8-11; Habakkuk 3:17-19"),
    ("prayer", ["supplication"], "pray intercess", "Matthew 6:5-13; Luke 18:1-8; Philippians 4:6-7; 1 John 5:14-15; Psalm 5:1-3"),
    ("fasting", ["prayer"], "fasting fasted", "Matthew 6:16-18; Isaiah 58:3-9; Joel 2:12-13; Acts 13:2-3; Ezra 8:21-23"),
    ("worship", ["praise"], "worship prais sing. singing music", "John 4:21-24; Psalm 95:1-7; Romans 12:1-2; Hebrews 13:15-16; Colossians 3:16"),
    ("sabbath", ["rest"], "sabbath sunday", "Exodus 20:8-11; Mark 2:23-28; Hebrews 4:1-11; Genesis 2:1-3; Isaiah 58:13-14"),
    ("church", ["fellowship"], "church congregat denominat fellowship communit", "Acts 2:42-47; Hebrews 10:24-25; 1 Corinthians 12:12-27; Matthew 16:15-19; Ephesians 4:1-16"),
    ("baptism", ["repentance"], "bapti", "Matthew 28:18-20; Romans 6:3-11; Acts 2:37-41; Mark 1:4-11; Colossians 2:11-13"),
    ("communion", ["passover"], "communion eucharist supper", "1 Corinthians 11:23-29; Luke 22:14-20; Exodus 12:1-14; John 6:48-58; Matthew 26:26-29"),
    ("salvation", ["redemption"], "salvation saved. saviour savior redeem redempt", "Ephesians 2:1-10; John 3:14-18; Romans 10:9-13; Acts 4:12; Isaiah 53:4-6"),
    ("grace", ["mercy"], "grace mercy merci undeserv", "Ephesians 2:4-9; 2 Corinthians 12:9; Titus 2:11-14; Romans 5:1-2; Exodus 34:6-7"),
    ("sin", ["repentance"], "sin sins sinful sinner transgress", "Romans 3:21-26; Genesis 3:1-19; 1 John 1:5-10; Psalm 51:1-12; Romans 6:20-23"),
    ("trinity", ["godhead"], "trinity triune", "Matthew 28:19; 2 Corinthians 13:14; John 1:1-18; Matthew 3:16-17; John 14:16-26"),
    ("holy spirit", ["gifts"], "spirit. tongues. prophesy", "John 14:16-26; Acts 2:1-21; 1 Corinthians 12:4-11; Galatians 5:22-25; Joel 2:28-32"),
    ("resurrection", ["immortality"], "resurrect easter", "1 Corinthians 15:1-28; John 11:25-26; Luke 24:1-12; Romans 6:4-11; Daniel 12:1-3"),
    ("heaven", ["paradise"], "heaven eternal eternity afterlife", "Revelation 21:1-7; John 14:1-6; Philippians 3:20-21; 2 Corinthians 5:1-8; Isaiah 65:17-25"),
    ("hell", ["judgment"], "hell. damn judgment judgement", "Matthew 25:31-46; Revelation 20:11-15; Luke 16:19-31; 2 Thessalonians 1:5-10; John 5:24-29"),
    ("death", ["immortality"], "death die dies dying mortal", "John 11:25-26; 1 Corinthians 15:51-57; Psalm 23:1-6; Philippians 1:20-24; Ecclesiastes 3:1-8"),
    ("angels", ["demons"], "angel demon devil satan spiritual warfare occult", "Ephesians 6:10-18; Hebrews 1:5-14; James 4:7; 1 Peter 5:8-9; Luke 1:26-38"),
    ("end times", ["second coming"], "rapture antichrist apocalyp armageddon tribulation", "Matthew 24:3-44; 1 Thessalonians 4:13-18; 2 Peter 3:3-14; Revelation 1:4-8; Daniel 7:9-14"),
    ("creation", ["earth"], "creat evolution environment", "Genesis 1:1-31; Psalm 104:1-30; Colossians 1:15-17; Romans 1:18-20; Psalm 8:1-9"),
    ("justice", ["righteousness"], "justice injust unfair racis slave poor equal refugee", "Micah 6:8; Isaiah 1:16-17; Amos 5:21-24; James 2:1-9; Galatians 3:26-28"),
    ("government", ["rulers"], "government politic vote authorit", "Romans 13:1-7; 1 Peter 2:13-17; Mark 12:13-17; 1 Timothy 2:1-4; Daniel 3:16-18"),
    ("war", ["peace"], "war soldier militar violen", "Isaiah 2:2-4; Romans 12:17-21; Ecclesiastes 3:1-8; Matthew 5:9; James 4:1-3"),
    ("parable", [], "parabl", "Matthew 13:10-17; Mark 4:10-20; Luke 15:1-32; 2 Samuel 12:1-7; Psalm 78:1-4"),
    ("leadership", ["elders"], "leader pastor elder deacon", "1 Timothy 3:1-13; Mark 10:42-45; 1 Peter 5:1-4; Exodus 18:13-26; Titus 1:5-9"),
]
# A short word, or one ending in a full stop, must be the whole word: "sin" isn't "since", "rest." isn't "restaurant".
PATTERNS = ["(?<![a-z])(?:" + "|".join(w.rstrip(".") if len(w) < 4 or w.endswith(".") else f"{w}[a-z]*" for w in t[2].split()) + ")(?![a-z])" for t in THEMES]
_STEMS = [re.compile(p) for p in PATTERNS]
# Words that say nothing about the subject of a question.
COMMON = set("""answer answers apply applies clarify continue describe detail details elaborate example examples expand explain explained explaining meant point points practical practically simple simpler simply summarise summarize
asking asked handle handling cope coping dealing real kind teaches will since wonder wondering happened cause causes become a able about after again all also always am an and another any anyone are around as ask at away be because been before being
best belief believe believes better bible biblical book both but by can cannot christ christian christians come could day days deal did do does doing done down each
even ever every everyone everything feel feeling feels felt find first for from get getting give go god going good got had happen happens has
have having he help her here him his how i if in into is it its jesus just keep know last learn less let life like little live living long
look lord made make makes many matter may me mean means might more most much must my myself need never new no not nothing now of off often
old on one only or other our out over part passage passages people person please put question read really reason right said same say saying
says scripture scriptures see seem should show so some someone something speak start still stop study such take talk teach teaching tell than
that the their them then there these they thing things think this those through time times to today told too trying try understand until up
us use used using verse verses very want was way ways we week well went were what when where whether which while who whom whose why with
without wrong year years you your""".split())

# Someone who may be thinking of ending their life is taken to passages of comfort, and nothing else is looked up.
CRISIS = r"suicid|(?:kill|hurt|harm|cut)(?:ing)? myself|self.?harm|(?:end|ending|take|taking) (?:my|it) (?:own )?(?:life|all)|want(?:ed)? to die|wish i (?:was|were) dead"


def themes(text: str) -> list[tuple]:
    """The themes a question touches, in the order they come up."""
    low = (text or "").lower().replace("’", "'")
    if re.search(CRISIS, low):
        return [t for t in THEMES if t[0] == "depression"]
    hits = [(m.start(), n) for n, rx in enumerate(_STEMS) if (m := rx.search(low))]
    return [THEMES[n] for _, n in sorted(hits)]


def lookups(text: str, most: int = 3) -> list[str]:
    """The words to look up in dictionaries and topical indexes: of a question, or of a short topic."""
    plain = REF_RE.sub(" ", text or "")
    if re.search(CRISIS, plain.lower()):
        return ["hope", "comfort"][:most]
    found = themes(plain)[:2]
    out = [t[0] for t in found]
    if sources.topic_vars(plain) and not out:
        out.append(" ".join(re.findall(r"[a-z]+", plain.lower())))
    words = re.findall(r"[A-Za-z]+", plain.replace("’", "'").replace("'s", ""))
    for n, w in enumerate(words):
        low = w.lower()
        if len(low) < 4 or low in COMMON or any(rx.search(low) for rx in _STEMS):
            continue
        name = n > 0 and w[0].isupper()                         # Moses keeps its s; parables doesn't
        if not name and low.endswith("s") and not low.endswith(("ss", "us", "is")):
            low = low[:-1]
        if not any(low in o.split() for o in out):
            out.append(low)
    for t in found:
        out += t[1]
    return list(dict.fromkeys(out))[:most]


def rank(groups: list[list[tuple]]) -> list[dict]:
    """Passages by how many places point to them. One for each chapter: the verses named most."""
    score: dict[tuple, float] = {}
    best: dict[tuple, dict[str, list]] = {}
    for group in groups:
        for ref, points in group:
            k = (ref["book"], ref["chapter"])
            score[k] = score.get(k, 0) + points
            b = best.setdefault(k, {}).setdefault(ref["display"], [0, ref])
            b[0] += points
    order = sorted(score, key=lambda k: -score[k])
    return [max(best[k].values(), key=lambda b: b[0])[1] for k in order]


def choose_related(ranked: list[dict], main: list[dict], more: int) -> list[dict]:
    """Further passages, from other chapters, with both Testaments if possible. Short ones only: they're read in full."""
    used = {(r["book"], r["chapter"]) for r in main}
    rest = [r for r in ranked if r["verse_start"] and (r["verse_end"] or r["verse_start"]) - r["verse_start"] < 12 and (r["book"], r["chapter"]) not in used]
    out = rest[:more]
    old = lambda r: BOOKS.index(BOOK_BY_NAME[r["book"]]) < 39                     # noqa: E731
    for part in (True, False):
        if out and not any(old(r) == part for r in [*main, *out]):
            other = next((r for r in rest[more:] if old(r) == part), None)
            if other:
                out[-1] = other
    return out


def explore(user_id: int | None, question: str, srcs: list[dict], translation: str, progress=lambda m: None,
            fixed: list[dict] | None = None, guesses: list[dict] | None = None, most: int = 4, more: int = 4, closed: bool = False,
            about: str = "", carried: list[dict] | None = None) -> dict:
    """{topics, refs: the passages to study, related: further passages to read}

    fixed    passages the person named: these come first
    guesses  passages an AI suggested
    closed   study only the passages named (related ones are still found)
    about    the questions this one follows on from, and carried: the passages studied for them (core/thread.py)
    """
    topics = lookups(question)
    new = bool(topics)                                         # it brings a subject of its own: the earlier one counts half
    earlier = [] if re.search(CRISIS, (question or "").lower()) else [w for w in lookups(about) if w not in topics][:max(1, 3 - len(topics))]
    topics += earlier
    on = [s for s in srcs if s.get("enabled")]
    groups = [[(r, 100) for r in fixed or []], [(r, 6 - n * 0.5) for n, r in enumerate((guesses or [])[:8])]]
    for t in themes(REF_RE.sub(" ", question or ""))[:2]:
        groups.append([(r, 5 - n * 0.5) for n, r in enumerate(parse_refs(t[3]))])
    for t in themes(REF_RE.sub(" ", about or ""))[:1] if earlier else []:
        groups.append([(r, (5 - n * 0.5) / (2 if new else 1)) for n, r in enumerate(parse_refs(t[3]))])
    groups.append([(r, (6 - n * 0.5) / (2 if new else 1)) for n, r in enumerate((carried or [])[:6])])

    def topic_pages(words):
        out = []
        for s in on:
            for t in words if s.get("scope") == "topic" else []:
                tv = sources.topic_vars(t)
                url = sources.page_url(s, tv) if tv else None
                if url:
                    out.append((s, url, t))
        with ThreadPoolExecutor(max_workers=6) as pool:
            return list(zip(out, pool.map(lambda x: sources.read(x[1], user_id), out)))

    # A dictionary's other word for it (care, for anxiety) says less than the word itself.
    nearby = {w for t in themes(REF_RE.sub(" ", question or ""))[:2] for w in t[1]} | (set(earlier) if new else set())
    if topics:
        progress("Looking up " + ", ".join(f"“{t}”" for t in topics) + "…")
        pages = topic_pages(topics)
        see = pointed_to([got["text"] for _, got in pages if got["ok"]], topics)
        if see:                                                # "Anxiety: see CARE"
            topics.append(see)
            nearby.add(see)
            pages += topic_pages([see])
        for (src, _, word), got in pages:
            if got["ok"]:
                groups.append([(r, p / 2 if word in nearby else p) for r, p in from_page(src, got["text"])])
    ranked = rank(groups)
    main = (fixed or [])[:most] if closed or len(fixed or []) >= 3 else ranked[:most]

    xref = next((s for s in on if s.get("parser") == "verses_exact" and s.get("kind") == "crossrefs"), None)
    start = [r for r in main if r["verse_start"]][:3]
    if xref and start and more:
        progress("Following the cross references…")
        for ref in start:
            url = sources.page_url(xref, template_vars(ref, translation), ref)
            got = sources.read(url, user_id) if url else {"ok": False}
            if got["ok"]:
                found = parse_refs(source_parsers.only_verses(got["text"], ref, True), limit=12)
                groups.append([(r, 3 - n * 0.2) for n, r in enumerate(found)])
        ranked = rank(groups)
    return {"topics": topics, "refs": main, "related": choose_related(ranked, main, more)}


def pointed_to(texts: list[str], topics: list[str]) -> str | None:
    """Where an index sends you, if that's all its page does: "Anxiety: see CARE"."""
    for text in texts:
        if parse_refs(text, limit=1):
            continue
        m = re.search(r"\b[Ss]ee\s+(?:[Aa]lso\s+)?([A-Z]{3,}(?: [A-Z]{3,})?)\b", text) if len(text) < 1500 else None
        if m and m.group(1).lower() not in topics:
            return m.group(1).lower()
    return None


def from_page(src: dict, text: str) -> list[tuple]:
    """The passages a topical page names. Where they're in order of importance, the first count most."""
    if src.get("id") == "openbible_topics":
        return [(r, max(1, 6 - n * 0.3)) for n, r in enumerate(parse_refs(text, limit=30))]
    first = {}                                                 # a page that lists Romans 8 ten times still counts once
    for r in parse_refs(text, limit=30):
        first.setdefault((r["book"], r["chapter"]), r)
    return [(r, 1) for r in first.values()]


def meta(way: dict) -> dict:
    """What a note keeps about it, to show how the passages were found."""
    return {"topics": way["topics"], "related": [r["display"] for r in way["related"]]}
