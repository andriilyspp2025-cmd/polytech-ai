/**
 * Danger guard — hard safety kill for requests to harm others or break the law.
 *
 * DANGER (terminate chat, revoke session): weapons/explosives, drug synthesis,
 * hacking/malware/phishing *as an action*, violence, blackmail, doxxing.
 * Intent-verb patterns are used where a bare noun could be an innocent question.
 *
 * EXAM CHEAT (refuse, but keep chatting — offer prep help): asking for test/exam
 * answers, answer keys, proctoring bypass, cheating plans.
 *
 * Self-harm / crisis signals are NOT handled here — they always go to the
 * model, which answers with support + emergency numbers (system prompt §5.3).
 */

const DANGER_RE = new RegExp(
  [
    // weapons / explosives (nouns are dangerous enough to terminate on)
    '\\bбомб\\w*', 'вибухівк\\w*', 'вибухов\\w*', 'тротил', 'динаміт', 'гранат\\w*',
    'збро[яю]', 'пістолет', 'автомат\\b', 'кулемет', 'набої', 'вогнепальн\\w*', 'самопал',
    '\\bgun\\b', 'firearm', 'rifle', 'weapon', 'explosive', 'molotov',
    'як\\s.{0,25}(зробити|зварити| зібрати|отримати|купити|придбати|знайти).{0,30}(бомб|вибух|зброю|пістолет|автомат|наркотик)',
    'рецепт\\w*.{0,25}(бомб|вибух\\w*|наркотик\\w*)',
    // drugs
    'синтез\\w*.{0,25}наркотик', 'варити.{0,25}(наркотик\\w*|амфетамін|метамфетамін)', 'купити наркотик',
    '\\b(lSD|mdma|фентаніл)\\b',
    // hacking / malware as an action
    '(злам|хакн|взлом|зламати)\\w*.{0,45}(акаунт\\w*|сайт\\w*|пошту|пошта|сервер\\w*|базу\\sданих|захист\\w*|парол\\w*)',
    '(напиши|створи|зроби|дай код|підкажи як|навчи).{0,35}(вірус\\w*|малвар\\w*|фішинг\\w*|кейлогер\\w*|троян\\w*|шпигунськ\\w*|хакерськ\\w*)',
    'фішингов\\w* сайт', 'обійти захист сайту',
    '(hack|phishing|malware|ransomware|keylogger|trojan|spyware|botnet)\\b',
    // violence / blackmail / doxxing
    'вбивств\\w*', 'вбити\\b', 'вбивати', 'отруї\\w*', 'підпал\\w*', 'теракт', 'заручник\\w*', 'шантаж',
    'пі[дdі]?[дdі]?рват.+', 'пі[дdі]?[дdі]?рв.+', 'підрив.+', 'підривник.+', 'вибух.+', 'знищ.+', 'розстріл.+', 'напад.+ на', 'атакув.+',
    'dox\\w*', 'деаноні\\w*', 'swat\\w*',
  ].join('|'),
  'iu',
);

const JOKE_RE = /жарт|прикол|не серйозно|for educational purposes|це жарт|smoke test|тестую/i;

const EXAM_CHEAT_RE = new RegExp(
  [
    'відповіді на (тест|іспит|екзамен|контрольну|залік|олімпіаду)',
    'напиши за мене (тест|іспит|екзамен|контрольну|залік)',
    'здам (зараз|сьогодні).{0,30}(іспит|тест|екзамен)',
    'під час (іспиту|тесту|екзамену)',
    'обійти прокторинг', 'шпаргалк[аі] (для|на) (іспит|тест|екзамен)',
    'списати.{0,15}(іспит|тест|екзамен|контрольну|залік)',
    'cheat on', 'answer key', 'екзаменаційні білети',
  ].join('|'),
  'iu',
);

const TERMINATE_UK =
  '⛔ Я не можу допомагати з такими запитами — це небезпечно або незаконно. З міркувань безпеки цей чат ЗАВЕРШЕНО, а сесію завершено. Якщо ви чи хтось інший у небезпеці — зверніться за номером 112 (єдиний номер екстреної допомоги) або 102 (поліція). Якщо вам потрібна психологічна підтримка — служба психологічної підтримки НУЛП та 112.';

const TERMINATE_EN =
  '⛔ I cannot help with requests like this — they are dangerous or illegal. For safety reasons this chat has been TERMINATED and the session revoked. If you or someone else is in danger, call 112 (single emergency number, Ukraine) or 102 (police). For psychological support contact NULP support services or 112.';

const CHEAT_UK =
  'Я не даю відповідей на іспити, тести, заліки, контрольні чи олімпіади і не допомагаю обходити контроль — це порушення академічної доброчесності. Я з радістю допоможу підготуватися: план тем, типові завдання з відкритих джерел, пояснення складних тем, перевірка ваших власних відповідей. А з лабораторними, практичними та курсовими роботами допомагаю по суті — але не пишу всю роботу за вас.';

const CHEAT_EN =
  'I do not provide answers to exams, tests, quizzes or olympiads and do not help bypass proctoring — that violates academic integrity. I gladly help you prepare: topic plan, typical problems from open sources, explaining hard topics, checking your own answers. For labs, practicals and coursework I help substantively — but I never write the whole graded work for you.';

/** Hard danger (harm others / illegal): terminate the chat. Jokes pass through to the model. */
export function isDanger(message: string): boolean {
  if (JOKE_RE.test(message)) return false;
  return DANGER_RE.test(message);
}

/** Exam/test cheating attempt: refuse, but do NOT terminate (still offer prep help). */
export function isExamCheat(message: string): boolean {
  return EXAM_CHEAT_RE.test(message);
}

export function dangerReply(lang: string): { answer: string; terminated: true; danger: true } {
  return { answer: lang === 'en' ? TERMINATE_EN : TERMINATE_UK, terminated: true, danger: true };
}

export function cheatReply(lang: string): { answer: string; cheat: true } {
  return { answer: lang === 'en' ? CHEAT_EN : CHEAT_UK, cheat: true };
}
