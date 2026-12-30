"""robots.txt: what a site allows programs to fetch in bulk. The offline downloader always asks first.

Small on purpose, and the same as web/core/local/robots.js (the tests compare the two).
"""
import re
from urllib.parse import urlsplit

AGENT = "tolle"


def parse(text: str) -> dict:
    """The rules that apply to Tolle: {"rules": [(allow, pattern)], "delay": seconds}."""
    groups: list[dict] = []
    current, in_agents = None, False
    for line in (text or "").splitlines():
        line = line.split("#", 1)[0].strip()
        if ":" not in line:
            continue
        key, value = (x.strip() for x in line.split(":", 1))
        key = key.lower()
        if key == "user-agent":
            if not in_agents:
                current = {"agents": [], "rules": [], "delay": 0.0}
                groups.append(current)
            current["agents"].append(value.lower())
            in_agents = True
            continue
        in_agents = False
        if current is None:
            continue
        if key in ("allow", "disallow") and value:
            current["rules"].append((key == "allow", value))
        elif key == "crawl-delay":
            m = re.match(r"\d+(\.\d+)?", value)
            current["delay"] = float(m.group()) if m else 0.0
    mine = [g for g in groups if AGENT in g["agents"]] or [g for g in groups if "*" in g["agents"]]
    return {"rules": [r for g in mine for r in g["rules"]], "delay": max([g["delay"] for g in mine] or [0.0])}


def allowed(rules: dict, url: str) -> bool:
    """The longest matching rule wins; Allow wins a tie."""
    u = urlsplit(url)
    path = (u.path or "/") + (f"?{u.query}" if u.query else "")
    best, ok = -1, True
    for allow, pattern in rules["rules"]:
        rx = re.escape(pattern).replace(r"\*", ".*")
        if rx.endswith(r"\$"):
            rx = rx[:-2] + "$"
        if re.match(rx, path) and (len(pattern) > best or (len(pattern) == best and allow)):
            best, ok = len(pattern), allow
    return ok
