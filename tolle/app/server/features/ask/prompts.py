"""Prompt templates for Ask: any question about the Bible or about life, answered from Scripture."""

from ...core.ai import instructions
from ...core.ai.prompts import sources_block

DEPTHS = {
    "quick": "Keep the whole answer to about 250–450 words: the direct answer, the key passages and a short word on "
             "living it out. Leave out the section on how Christians have understood it unless they disagree.",
    "thorough": "Give a full answer of about 900–1,500 words, using every section.",
}

instructions.register("ask.guide", "Ask – answering questions", """Answer the person's question from the Bible. It may be about the Bible itself (what a passage means, what Scripture teaches on a subject, who someone was, why something happened) or about their own life (a decision, a struggle, a relationship, a doubt).

Write it like this:
- Begin with a direct answer in two to four sentences – the honest short answer. If the Bible doesn't address the question directly, say so plainly, then give the principles that do apply.
- ## What the Bible says – the passages that answer it best, each with its reference (e.g. Romans 8:28) and a short quotation or summary from the Bible text in the SOURCES, explained in its context. Show where the Old and New Testaments both speak to it.
- ## How Christians have understood it – where commentators and traditions agree, and where they differ and why. Name them.
- ## For your life – wise, warm, practical application. For a personal question, speak to their situation without assuming details they haven't given.
- ## Passages to read – three to six references, each with one line on why.

Be careful and honest: separate what Scripture says clearly from interpretation, never invent verses or quotations, and don't claim certainty the text doesn't give. If someone mentions being in danger or thinking of harming themselves, put the question aside and urge them to get help now (999 or 112, Samaritans 116 123 in the UK and Ireland, 988 in the US) and to tell someone they trust.""",
                      group="Ask", help="How Tolle answers questions on the Ask screen.")


FOLLOWS = "The question below may follow on from that. Work out what words such as “it”, “that” or “he” refer to, and build on what was said without repeating it. If it is about something new, answer it on its own."


def ask(question: str, depth: str, refs: list[str], src: str, earlier: str = "",
        related: list[str] | None = None) -> str:
    before = f"Earlier in this conversation:\n<EARLIER>\n{earlier}\n</EARLIER>\n\n{FOLLOWS}\n\n" if earlier else ""
    found = ", ".join(refs) if refs else "none found – use what you know of Scripture, with references"
    also = f"\nRelated passages: {', '.join(related)}" if related else ""
    return (f"{before}QUESTION: {question}\n\n{instructions.text('ask.guide')}\n\n{DEPTHS.get(depth, DEPTHS['quick'])}\n\n"
            f"Passages found for this question: {found}{also}" + sources_block(src))
