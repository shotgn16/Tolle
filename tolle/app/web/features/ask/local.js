// Ask on the device (mirrors server/features/ask).
import SHARED from '../../core/local/shared.js';
import { AIError } from '../../core/local/ai.js';
import { parseRefs } from '../../core/local/bible.js';
import * as J from '../../core/local/jobs.js';
import { sourcesBlock } from '../../core/local/prompts.js';
import * as settings from '../../core/local/settings.js';
import { formatForPrompt, gather, sourceMeta } from '../../core/local/sources.js';
import { db } from '../../core/local/store.js';
import * as S from '../../core/local/studies.js';

const QUICK_SOURCES = new Set(['text', 'commentaries']);
const LIMITS = { quick: [4, 14000], thorough: [6, null] };

export function askPrompt(question, depth, refs, src, earlier = '') {
  const before = earlier ? `Earlier in this conversation:\n<EARLIER>\n${earlier}\n</EARLIER>\n\n` : '';
  const found = refs.length ? refs.join(', ') : 'none found – use what you know of Scripture, with references';
  return `${before}QUESTION: ${question}\n\n${settings.text('ask.guide')}\n\n${SHARED.ask_depths[depth] || SHARED.ask_depths.quick}\n\n`
    + `Passages found for this question: ${found}${sourcesBlock(src)}`;
}

async function findPassages(cfg, params, question, progress) {
  const depth = LIMITS[params.depth] ? params.depth : 'quick';
  const most = LIMITS[depth][0];
  const refs = parseRefs(question, most);
  if (refs.length < 3) {
    progress('Finding the passages that answer your question…');
    const seen = new Set(refs.map((r) => r.display));
    for (const r of await J.suggestRefs(cfg, params._provider, params._model, `answering this question from the Bible: ${question}`, most)) {
      if (!seen.has(r.display) && refs.length < most) { refs.push(r); seen.add(r.display); }
    }
  }
  return refs;
}

function earlierIn(studyId) {
  return db.all('entries', (e) => e.study_id === Number(studyId) && (e.type === 'question' || e.type === 'answer'))
    .sort((a, b) => a.id - b.id).slice(-4)
    .map((e) => `${e.type === 'question' ? 'QUESTION' : 'ANSWER'}: ${(e.content || '').slice(0, 3000)}`).join('\n\n');
}

export function register(engine) {
  engine.jobs({
    ask: [
      async ({ params, cfg, progress }) => {
        const question = (params.question || '').trim();
        if (!question) throw new AIError('Type a question first.');
        const depth = LIMITS[params.depth] ? params.depth : 'quick';
        let earlier = '';
        if (params.study_id) { S.getStudy(params.study_id); earlier = earlierIn(params.study_id); }
        const refs = await findPassages(cfg, params, question, progress);
        const srcs = depth === 'thorough' ? cfg.sources : cfg.sources.filter((s) => QUICK_SOURCES.has(s.kind));
        let budget = J.budget(cfg, params._provider);
        if (LIMITS[depth][1]) budget = Math.min(budget, LIMITS[depth][1]);
        const results = await gather(refs, srcs, cfg['bible.translation'], budget, progress);
        const names = refs.map((r) => r.display);
        return {
          messages: [J.systemMessage(cfg), { role: 'user', content: askPrompt(question, depth, names, formatForPrompt(results), earlier) }],
          meta: { sources: sourceMeta(results), refs: names, depth },
        };
      },
      async ({ params, meta, text, thinking, model }) => {
        const question = params.question.trim();
        const sid = params.study_id ? Number(params.study_id)
          : S.createStudy('question', question.length <= 120 ? question : `${question.slice(0, 117)}…`, { depth: meta.depth });
        S.addEntry(sid, 'user', 'question', 'Question', question);
        const eid = S.addEntry(sid, 'ai', 'answer', 'Answer', text, J.modelMeta(meta, params, model, thinking));
        return { study_id: sid, entry_id: eid, refs: meta.refs || [] };
      },
    ],
  });
}
