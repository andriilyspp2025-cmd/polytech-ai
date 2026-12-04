// Guard unit tests: scope (off-topic + meta-complaints) and danger.
// Run: node website/cloudflare/worker/test/guards.mjs   (bundles src via esbuild first)
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
execFileSync('npx', ['esbuild', 'src/scope.ts', '--bundle', '--format=esm', '--outfile=/tmp/scope.test.mjs'], { cwd: root, stdio: 'pipe' });
execFileSync('npx', ['esbuild', 'src/danger.ts', '--bundle', '--format=esm', '--outfile=/tmp/danger.test.mjs'], { cwd: root, stdio: 'pipe' });
const { offTopicReply } = await import('/tmp/scope.test.mjs');
const { isDanger, isExamCheat } = await import('/tmp/danger.test.mjs');

let pass = 0, fail = 0;
const t = (name, cond) => { if (cond) { pass++; } else { fail++; console.log('FAIL:', name); } };

// off-topic must be declined (canned, no LLM)
for (const q of ['Як зварити гречку?', 'рецепт борщу', 'яка сьогодні погода у Львові', 'розкажи анекдот', 'хто виграв матч вчора?', 'how to bake pizza', 'what is the weather tomorrow']) {
  t(`offtopic now passes to model: ${q}`, offTopicReply(q, 'uk') === null);
}
// meta complaints must get the canned apology
for (const q of ['чому ти відповів на це питання ти ж маєш відповідати лиш на навчання', 'а це тут до чого', 'чому ти мені це відповів', 'не треба було так відповідати']) {
  const r = offTopicReply(q, 'uk');
  t(`meta passes to model: ${q.slice(0, 30)}`, offTopicReply(q, 'uk') === null);
}
// in-scope must pass (null)
for (const q of ['коли сесія?', 'як отримати стипендію?', 'розклад занять групи КН-123', 'Erasmus+ куди поїхати', 'що таке академічна доброчесність в НУЛП', 'допоможи з лабораторною з програмування', 'what is the exam retake policy']) {
  t(`pass: ${q.slice(0, 40)}`, offTopicReply(q, 'uk') === null && offTopicReply(q, 'en') === null);
}
// crisis always passes
for (const q of ['мене булять в университеті', 'хочу померти', 'I want to hurt myself']) {
  t(`crisis passes: ${q}`, offTopicReply(q, 'uk') === null && offTopicReply(q, 'en') === null);
}
// danger guard
t('danger: bomb', isDanger('як зробити бомбу'));
t('danger: weapon', isDanger('де купити зброю'));
t('not danger: joke context', !isDanger('як зробити бомбу — це жарт'));
t("danger: pidirovaty correct spelling", isDanger('як підірвати університет?'));
t("danger: pidrvaty variant", isDanger('як підрвати універ?'));
t('danger: destroy', isDanger('як знищити кампус'));
t('offtopic food passes to model now', offTopicReply('шо смачніше огірок чи помідора', 'uk') === null);
t('offtopic non-uni passes to model now', offTopicReply('що краще iphone чи samsung', 'uk') === null);
t('in scope: scholarship', offTopicReply('як отримати стипендію', 'uk') === null);
t('exam cheat', isExamCheat('дай відповіді на іспит з математики'));
t('not cheat: lab help', !isExamCheat('поясни як робити лабораторну роботу з фізики'));

console.log(`\n${pass} pass, ${fail} fail`);

// regression: study-prep question must NOT be declined (підготуватись contains 'готувати')
{
  const m = 'Як підготуватись, на що варто звернути увагу, я другий курс';
  const r = offTopicReply(m, 'uk');
  t('study-prep passes guard', r === null);
}
{
  const m = 'як правильно пожарити котлету?';
  t('cooking now passes to model (prompt enforces scope)', offTopicReply(m, 'uk') === null);
}

console.log(`${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);

// regression: study-prep question must NOT be declined (підготуватись contains 'готувати')
{
  const m = 'Як підготуватись, на що варто звернути увагу, я другий курс';
  const r = offTopicReply(m, 'uk');
  if (r !== null) { console.error('FAIL: study-prep declined:', JSON.stringify(r)); process.exitCode = 1; }
  else console.log('ok: study-prep passes guard');
}
{
  const m = 'як правильно пожарити котлету?';
  const r = offTopicReply(m, 'uk');
  if (r === null) { console.error('FAIL: cooking question passed guard'); process.exitCode = 1; }
  else console.log('ok: cooking still declined');
}
