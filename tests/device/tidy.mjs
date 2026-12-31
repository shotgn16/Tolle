// How AI answers are tidied for reading:  node tests/device/tidy.mjs
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { tidy } = await import(pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), '../../tolle/app/web/core/tidy.js')));
const sources = [
  { name: 'Bible text (bible-api.com)', ref: 'Jude 1', url: 'https://bible-api.com/Jude%201?translation=web&single_chapter_book_matching=indifferent' },
  { name: 'StudyLight – commentaries', ref: 'Jude 1:1', url: 'https://www.studylight.org/commentary/jude/1-1.html' },
  { name: 'Bible Hub – commentaries', ref: 'Jude 1:1', url: 'https://biblehub.com/commentaries/jude/1-1.htm' },
  { name: 'Adam Clarke – Commentary', ref: 'Jude 1', url: 'https://bible.helloao.org/api/c/adam-clarke/JUD/1.json' },
];
let bad = 0;
const is = (what, input, want, opt = { sources }) => {
  const got = tidy(input, opt);
  console.log(`${got === want ? '  ✓' : '  ✗'} ${what}`);
  if (got !== want) { bad += 1; console.log(`      got  ${got}\n      want ${want}`); }
};
const clarke = '#/source?url=https%3A%2F%2Fbible.helloao.org%2Fapi%2Fc%2Fadam-clarke%2FJUD%2F1.json&name=Adam%20Clarke%20%E2%80%93%20Commentary&ref=Jude%201';
const jude = '[Bible text, Jude 1](#/bible?book=Jude&chapter=1)';

console.log('From a real answer (Gemma 4 E2B on a phone)');
is('servant', '**Servant ($\\delta\\omicron\\tilde{u}\\lambda o\\varsigma$ / *doulos*):** In Jude 1:1', '**Servant (δοῦλος / *doulos*):** In Jude 1:1');
is('called', '**Called ($\\kappa\\lambda\\eta\\tau\\acute{\\omega}$ / *klētō*):**', '**Called (κλητώ / *klētō*):**');
is('a misspelt address in brackets', 'Egypt [https://bibleapi.com/Jude%201?translation=web&single_chapter_book_matching=indifferent].', `Egypt (${jude}).`);
is('the same with dashes for underscores', 'Gomorrah [https://bibleapi.com/Jude%201?translation=web&single_chapter-book-matching=indifferent].', `Gomorrah (${jude}).`);
is('a study site', 'brother) [https://studylight.org/commentary/jude/1-1.html].', 'brother) ([StudyLight, Jude 1:1](https://www.studylight.org/commentary/jude/1-1.html)).');

console.log('Greek and Hebrew');
is('final sigma', '$\\lambda\\acute{o}\\gamma o\\sigma$', 'λόγος');
is('several words', '$\\pi\\iota\\sigma\\tau\\iota\\varsigma \\text{ and } \\chi\\acute{\\alpha}\\rho\\iota\\varsigma$', 'πιστις and χάρις');
is('letters already right', 'the word $ἀγάπη$ and \\(חֶסֶד\\)', 'the word ἀγάπη and חֶסֶד');
is('without dollar signs', 'love (\\alpha\\gamma\\acute{\\alpha}\\pi\\eta) here', 'love (αγάπη) here');
is('arrows', 'sin $\\rightarrow$ death', 'sin → death');
is('money is left alone', 'It cost $5 and then $10 more.', 'It cost $5 and then $10 more.');
is('code is left alone', 'Use `$\\alpha$` here', 'Use `$\\alpha$` here');

console.log('Links');
is('a good link stays', 'see [Clarke](https://bible.helloao.org/api/c/adam-clarke/JUD/1.json).', `see [Clarke](${clarke}).`);
is('another verse isn’t mistaken for this one', '[x](https://biblehub.com/commentaries/jude/1-2.htm)', '[x](https://biblehub.com/commentaries/jude/1-2.htm)');
is('a misspelt link is repaired', '[Hub](https://biblehub.com/commentary/jude/1-1.htm)', '[Hub](https://biblehub.com/commentaries/jude/1-1.htm)');
is('a bare address', 'Source: https://biblehub.com/commentaries/jude/1-1.htm.', 'Source: [Bible Hub, Jude 1:1](https://biblehub.com/commentaries/jude/1-1.htm).');
is('another site keeps its address', 'at https://example.org/a_(b)?c=1, yes', 'at [example.org](https://example.org/a_%28b%29?c=1), yes');
is('a source by name', 'He agrees [Adam Clarke].', `He agrees ([Adam Clarke](${clarke})).`);
is('two at once', 'So [Adam Clarke; Bible Hub].', `So ([Adam Clarke](${clarke}); [Bible Hub](https://biblehub.com/commentaries/jude/1-1.htm)).`);
is('other brackets stay', '[illegible] and [x] and [1]', '[illegible] and [x] and [1]');
is('a table row and a list stay', '| a | b |\n- [ ] do it', '| a | b |\n- [ ] do it');
is('downloads keep web addresses', '[https://bibleapi.com/Jude%201?translation=web&single_chapter_book_matching=indifferent]',
  '([Bible text, Jude 1](https://bible-api.com/Jude%201?translation=web&single_chapter_book_matching=indifferent))', { sources, inApp: false });
is('nothing', null, '');
console.log(bad ? `\n${bad} failed` : '\nAll tidy checks passed');
process.exit(bad ? 1 : 0);
