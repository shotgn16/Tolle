"""Ask: any question about the Bible or about life. Tolle finds the passages, reads the sources and answers."""
from ...core import db, jobs, sources, store, trail
from ...core.ai.providers import AIError
from ...core.bible import parse_refs
from ...core.crypto import dec
from .. import Feature
from . import prompts

# Both follow the topic through dictionaries, topical indexes and cross references (core/trail.py). Quick answers then
# read the main kinds of source for a few passages; thorough ones read every source for more of them.
QUICK_SOURCES = {"text", "commentaries", "crossrefs", "dictionary", "pastoral"}
LIMITS = {"quick": (3, 3, 14000), "thorough": (6, 6, None)}      # passages to study, related ones to read, characters


def find_passages(user_id, cfg, params, question: str, progress, srcs: list[dict]) -> dict:
    """The passages in the question itself, those the AI and the topical indexes point to, and related ones."""
    depth = params.get("depth") if params.get("depth") in LIMITS else "quick"
    most, more, _ = LIMITS[depth]
    refs = parse_refs(question, limit=most)
    guesses = []
    if len(refs) < 3:
        progress("Finding the passages that answer your question…")
        guesses = jobs.suggest_refs(cfg, params["_provider"], params["_model"],
                                    f"answering this question from the Bible: {question}", n=most)
    return trail.explore(user_id, question, srcs, cfg["bible.translation"], progress, refs, guesses, most, more)


def earlier_in(user_id: int, study_id: int) -> str:
    """The last few questions and answers of a thread, so a follow-up makes sense."""
    rows = db.q("SELECT author, type, content_enc FROM entries WHERE study_id=? AND user_id=? AND type IN ('question','answer') "
                "ORDER BY id DESC LIMIT 4", (study_id, user_id))
    parts = [f"{'QUESTION' if r['type'] == 'question' else 'ANSWER'}: {(dec(r['content_enc']) or '')[:3000]}" for r in reversed(rows)]
    return "\n\n".join(parts)


def prepare(user_id, params, cfg, progress):
    question = (params.get("question") or "").strip()
    if not question:
        raise AIError("Type a question first.")
    depth = params.get("depth") if params.get("depth") in LIMITS else "quick"
    earlier = ""
    if params.get("study_id"):
        store.get_study(user_id, int(params["study_id"]))
        earlier = earlier_in(user_id, int(params["study_id"]))
    srcs = cfg["sources"] if depth == "thorough" else [s for s in cfg["sources"] if s.get("kind") in QUICK_SOURCES]
    way = find_passages(user_id, cfg, params, question, progress, srcs)
    budget = jobs.budget(cfg, params["_provider"])
    if LIMITS[depth][2]:
        budget = min(budget, LIMITS[depth][2])
    results = sources.gather(way["refs"], srcs, cfg["bible.translation"], budget, progress, topics=way["topics"],
                             user_id=user_id, related=way["related"])
    names = [r["display"] for r in way["refs"]]
    msgs = [jobs.system_message(cfg), {"role": "user", "content": prompts.ask(
        question, depth, names, sources.format_for_prompt(results), earlier,
        [r["display"] for r in way["related"]])}]
    return msgs, None, {"sources": jobs.source_meta(results), "refs": names, "depth": depth, "trail": trail.meta(way)}


def finish(user_id, params, meta, text, thinking, model):
    question = params["question"].strip()
    sid = int(params["study_id"]) if params.get("study_id") else store.create_study(
        user_id, "question", question if len(question) <= 120 else question[:117] + "…", {"depth": meta.get("depth")})
    store.add_entry(user_id, sid, "user", "question", "Question", question)
    eid = store.add_entry(user_id, sid, "ai", "answer", "Answer", text, jobs.model_meta(meta, params, model, thinking))
    return {"study_id": sid, "entry_id": eid, "refs": meta.get("refs", [])}


FEATURE = Feature(
    id="ask",
    name="Ask",
    description="Ask anything about the Bible or life, answered from Scripture",
    jobs={"ask": (prepare, finish)},
)
