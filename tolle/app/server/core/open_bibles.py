"""Whole Bibles in one download, from the open-bibles project on GitHub.

bible-api.com asks apps not to download a whole Bible through it (15 requests every 30 seconds) and points
to these files, which it is built from. One file is read and split into chapters, each kept in exactly the
shape Tolle keeps a chapter from bible-api.com ("John 3:16 For God so loved…"), so everything that reads
one can read the other.

web/core/local/open-bibles.js is the same reader for the phone app; the tests compare the two.
"""
import html
import re

from .bible import BOOKS

BASE = "https://raw.githubusercontent.com/seven1m/open-bibles/master/"
# translation: (file, name, rough size of the download in MB)
FILES = {
    "web": ("eng-web.usfx.xml", "World English Bible", 6.2),
    "webbe": ("eng-gb-webbe.usfx.xml", "WEB British Edition", 18.7),
    "kjv": ("eng-kjv.osis.xml", "King James Version", 10.1),
    "asv": ("eng-asv.zefania.xml", "American Standard (1901)", 5.2),
    "bsb": ("eng-bsb.usfx.xml", "Berean Standard Bible", 17.6),
    "bbe": ("eng-bbe.usfx.xml", "Bible in Basic English", 4.7),
    "darby": ("eng-darby.zefania.xml", "Darby", 5.2),
    "dra": ("eng-dra.usfx.xml", "Douay-Rheims", 16.7),
    "oeb-us": ("eng-us-oeb.osis.xml", "Open English Bible (US)", 2.8),
    "oeb-cw": ("eng-gb-oeb.osis.xml", "Open English Bible (UK)", 2.8),
}

_USFX = ("GEN EXO LEV NUM DEU JOS JDG RUT 1SA 2SA 1KI 2KI 1CH 2CH EZR NEH EST JOB PSA PRO ECC SNG ISA JER LAM EZK DAN "
         "HOS JOL AMO OBA JON MIC NAM HAB ZEP HAG ZEC MAL MAT MRK LUK JHN ACT ROM 1CO 2CO GAL EPH PHP COL 1TH 2TH 1TI "
         "2TI TIT PHM HEB JAS 1PE 2PE 1JN 2JN 3JN JUD REV").split()
_OSIS = ("Gen Exod Lev Num Deut Josh Judg Ruth 1Sam 2Sam 1Kgs 2Kgs 1Chr 2Chr Ezra Neh Esth Job Ps Prov Eccl Song Isa Jer "
         "Lam Ezek Dan Hos Joel Amos Obad Jonah Mic Nah Hab Zeph Hag Zech Mal Matt Mark Luke John Acts Rom 1Cor 2Cor Gal "
         "Eph Phil Col 1Thess 2Thess 1Tim 2Tim Titus Phlm Heb Jas 1Pet 2Pet 1John 2John 3John Jude Rev").split()
_NAMES = [b[0] for b in BOOKS]
_BY_CODE = {**dict(zip(_USFX, _NAMES)), **dict(zip(_OSIS, _NAMES)), **{str(i + 1): n for i, n in enumerate(_NAMES)}}

_TAG = re.compile(r"<(/?)([A-Za-z][\w:]*)([^>]*?)(/?)>|<[!?][^>]*>")
_ATTR = re.compile(r'([\w:]+)="([^"]*)"')
# Footnotes, cross references, headings: not part of the verse.
_SKIP = {"f", "x", "s", "d", "h", "id", "toc", "cl", "cp", "vp", "ref", "note", "title", "NOTE", "CAPTION", "REMARK", "INFORMATION"}


def url(translation: str) -> str | None:
    return BASE + FILES[translation][0] if translation in FILES else None


def parse(xml: str) -> dict[tuple[str, int], str]:
    """{("John", 3): "John 3:1 …\\nJohn 3:2 …"} from a USFX, OSIS or Zefania file."""
    out: dict[tuple[str, int], list[str]] = {}
    book, chapter, verse = None, 0, 0
    buf: list[str] = []
    skip, depth = "", 0
    pos = 0

    def close():
        nonlocal verse
        if book and chapter and verse:
            text = " ".join(html.unescape("".join(buf)).split())
            if text:
                out.setdefault((book, chapter), []).append(f"{book} {chapter}:{verse} {text}")
        verse = 0
        buf.clear()

    for m in _TAG.finditer(xml):
        if verse and not skip:
            buf.append(xml[pos:m.start()])
        pos = m.end()
        name = m.group(2)
        if not name:
            continue
        closing, single = m.group(1) == "/", m.group(4) == "/"
        if skip:
            if name == skip and not single:
                depth += -1 if closing else 1
                if depth == 0:
                    skip = ""
            continue
        if name in _SKIP:
            if not closing and not single:
                skip, depth = name, 1
            continue
        if name in ("w", "wj", "q", "add", "transChange", "divineName", "k", "qs", "seg", "hi"):
            continue
        a = dict(_ATTR.findall(m.group(3)))
        if name in ("book", "BIBLEBOOK"):
            close()
            book = None if closing else _BY_CODE.get(a.get("id") or a.get("bnumber") or "")
            chapter = 0
        elif name in ("c", "CHAPTER"):
            if not closing:
                close()
                chapter = _int(a.get("id") or a.get("cnumber"))
        elif name in ("v", "VERS"):
            close()
            if not closing:
                verse = _int(a.get("id") or a.get("vnumber"))
        elif name == "ve":
            close()
        elif name == "verse":
            close()
            ref = (a.get("osisID") or "").split(" ")[0].split(".")
            if not closing and "eID" not in a and len(ref) >= 3:
                book, chapter, verse = _BY_CODE.get(ref[0]), _int(ref[1]), _int(ref[2])
        elif verse:
            buf.append(" ")      # a new line or paragraph inside a verse
    close()
    return {k: "\n".join(v) for k, v in out.items()}


def _int(s: str | None) -> int:
    m = re.match(r"\d+", s or "")
    return int(m.group()) if m else 0
