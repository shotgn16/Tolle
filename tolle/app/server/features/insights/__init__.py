"""Insights on a passage, a biblical topic, or an area of life."""
from ...core import jobs, sources, store, trail
from ...core.ai.providers import AIError
from ...core.bible import parse_refs
from .. import Feature
from . import prompts


def prepare(user_id, params, cfg, progress):
    query = (params.get("query") or "").strip()
    if not query:
        raise AIError("Please enter a passage, topic or area of life.")
    named, guesses = parse_refs(query, limit=6), []
    if not named:
        progress("Finding key passages…")
        guesses = jobs.suggest_refs(cfg, params["_provider"], params["_model"], query)
    way = trail.explore(user_id, query, cfg["sources"], cfg["bible.translation"], progress, named, guesses,
                        most=6 if named else 5, closed=bool(named))
    refs = way["refs"]
    results = sources.gather(refs, cfg["sources"], cfg["bible.translation"],
                             jobs.budget(cfg, params["_provider"]), progress, topics=way["topics"], user_id=user_id, related=way["related"])
    msgs = [jobs.system_message(cfg), {"role": "user", "content": prompts.insight(
        params.get("mode") or "topic", query, jobs.level(params), sources.format_for_prompt(results))}]
    return msgs, None, {"sources": jobs.source_meta(results), "refs": [r["display"] for r in refs], "trail": trail.meta(way)}


def finish(user_id, params, meta, text, thinking, model):
    sid = store.create_study(user_id, "insight", params["query"],
                             {"mode": params.get("mode"), "level": jobs.level(params), "query": params["query"]})
    eid = store.add_entry(user_id, sid, "ai", "insight", f"Insight ({jobs.level_name(params)})", text,
                          jobs.model_meta(meta, params, model, thinking))
    return {"study_id": sid, "entry_id": eid}


FEATURE = Feature(
    id="insights",
    name="Insights",
    description="Insight on a passage, topic or area of life",
    jobs={"insight": (prepare, finish)},
)
