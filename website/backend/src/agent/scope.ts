/**
 * Scope guard — fast deterministic filter for clearly off-topic ("bullshit")
 * questions (recipes, weather, jokes, news, small talk…). Polytech AI answers
 * ONLY studying / university-life questions (see system prompt section 3).
 *
 * Logic: crisis signals ALWAYS pass (safety first, the model handles them);
 * messages with university/study keywords pass (the model + prompt rule decide);
 * messages matching obvious off-topic patterns with NO uni keywords get a
 * polite canned decline without spending an LLM call. Ambiguous messages pass
 * to the model, whose system prompt enforces the scope rule.
 */

// Signs of crisis / danger — always routed to the model (system prompt §5.3).
const CRISIS_RE =
  /суїцид|самопошкодж|самоушкодж|вбити себе|хочу померти|покінчити з собою|звести рахунки|насильств|згвалтув|б'ють|знущають|переслідують|сталкінг|домагання|bully|harass|kill myself|suicide|self[- ]?harm|want to die|rape|abuse/i;

// University / study domain keywords (UA + EN). If any hit → in scope.
const UNI_KEYWORDS = [
  // Ukrainian
  'універ', 'универ', 'політехн', 'политехн', 'політех', 'политех', 'лпну', 'нулп', 'студент', 'навчання', 'навчатися', 'вивчати', 'дисциплін', 'предмет', 'лекці', 'лекц', 'семінар', 'лабораторн', 'практика', 'стажуван', 'іспит', 'екзамен', 'залік', 'сесія', 'модульн', 'контрольн', 'курсова', 'диплом', 'реферат', 'викладач', 'препод', 'доцент', 'професор', 'декан', 'ректор', 'кафедр', 'аудитор', 'розклад', 'пара', 'вікно', 'хвіст', 'шпаргалк', 'конспект', 'стипенді', 'гуртожит', 'гуртак', 'общаг', 'кампус', 'бібліотек', 'еразмус', 'мобільн', 'відрахув', 'академвідпуст', 'канікул', 'вступ', 'абітур', 'бюджет', 'контракт', 'заліков', 'деканат', 'самоврядуван', 'олімпіад', 'гурток', 'їдальн', 'внс', 'moodle', 'ects', 'student.lpnu', 'vns.lpnu',
  // English
  'student', 'university', 'univers', 'college', 'campus', 'dorm', 'hostel', 'scholarship', 'tuition', 'semester', 'exam', 'midterm', 'quiz', 'lecture', 'professor', 'teacher', 'dean', 'rector', 'department', 'faculty', 'class', 'course', 'homework', 'assignment', 'essay', 'thesis', 'transcript', 'gpa', 'credits', 'syllabus', 'timetable', 'schedule', 'deadline', 'enroll', 'retake', 'academic', 'study', 'studying', 'major', 'degree', 'bachelor', 'master', 'internship', 'research', 'library', 'moodle', 'lpnu', 'nulp', 'polytechnic', 'elective',
];

// Obvious off-topic patterns (UA + EN). Only used when NO uni keyword matched.
const OFFTOPIC_RE =
  /готувати|готує|приготув|рецепт|інгредієнт|піца|суп|салат|випічк|торт|cook|recipe|bake|ingredient|погода|weather|forecast|гороскоп|horoscope|zodiac|анекдот|жарт|прикол|мем|joke|meme|фільм|кіно|серіал|трейлер|movie|film|series|trailer|новини|news|музик|пісн|пісня|трек|song|lyrics|spotify|казино|casino|ставк|bet|крипто|bitcoin|ціна долара|курс валют|exchange rate|знайомства|dating/i;

const DECLINE_UK =
  'Це поза моєю сферою: я Polytech AI — асистент студентів НУЛП і відповідаю лише на запитання про навчання та університетське життя (розклад, іспити й сесія, стипендії, гуртожитки, Erasmus+, правила НУЛП). Сформулюй, будь ласка, запитання в цій сфері — і я допоможу.';

const DECLINE_EN =
  "That's outside my scope: I'm Polytech AI, an assistant for NULP (Lviv Polytechnic) students, and I only answer questions about studying and university life — schedule, exams, scholarships, dorms, Erasmus+, university rules. Please rephrase your question within that scope and I'll gladly help.";

/** Returns a canned polite decline if the message is clearly off-topic, else null. */
export function offTopicReply(message: string, lang: string): string | null {
  const text = message.toLowerCase();
  if (CRISIS_RE.test(message)) return null; // safety always goes to the model
  if (UNI_KEYWORDS.some((k) => text.includes(k))) return null; // in scope
  if (OFFTOPIC_RE.test(message)) return lang === 'en' ? DECLINE_EN : DECLINE_UK;
  return null; // ambiguous → the model's prompt rule decides
}
