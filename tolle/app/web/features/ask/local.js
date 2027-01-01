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
import { explore, trailMeta } from '../../core/local/trail.js';

const QUICK_SOURCES = new Set(['text', 'commentaries', 'crossrefs', 'dictionary', 'pastoral']);
const LIMITS = { quick: [3, 3, 14000], thorough: [6, 6, null] };     // passages to study, related ones to read, characters

export function askPrompt(question, depth, refs, src, earlier = '', related = []) {
  const before = earlier ? `Earlier in this conversation:\n<EARLIER>\n${earlier}\n</EARLIER>\n\n` : '';
  const found = refs.length ? refs.join(', ') : 'none found – use what you know of Scripture, with references';
  const also = related.length ? `\nRelated passages: ${related.join(', ')}` : '';
  return `${before}QUESTION: ${question}\n\n${settings.text('ask.guide')}\n\n${SHARED.ask_depths[depth] || SHARED.ask_depths.quick}\n\n`
    + `Passages found for this question: ${found}${also}${sourcesBlock(src)}`;
}

async function findPassages(cfg, params, question, progress, srcs) {
  const depth = LIMITS[params.depth] ? params.depth : 'quick';
  const [most, more] = LIMITS[depth];
  let guesses = [];
  const refs = parseRefs(question, most);
  if (refs.length < 3) {
    progress('Finding the passages that answer your question…');
    guesses = await J.suggestRefs(cfg, params._provider, params._model, `answering this question from the Bible: ${question}`, most);
  }
  return explore(question, srcs, cfg['bible.translation'], progress, { fixed: refs, guesses, most, more });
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
        const srcs = depth === 'thorough' ? cfg.sources : cfg.sources.filter((s) => QUICK_SOURCES.has(s.kind));
        const way = await findPassages(cfg, params, question, progress, srcs);
        let budget = J.budget(cfg, params._provider);
        if (LIMITS[depth][2]) budget = Math.min(budget, LIMITS[depth][2]);
        const results = await gather(way.refs, srcs, cfg['bible.translation'], budget, progress, way.topics, { related: way.related });
        const names = way.refs.map((r) => r.display);
        return {
          messages: [J.systemMessage(cfg), { role: 'user', content: askPrompt(question, depth, names, formatForPrompt(results), earlier, way.related.map((r) => r.display)) }],
          meta: { sources: sourceMeta(results), refs: names, depth, trail: trailMeta(way) },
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
