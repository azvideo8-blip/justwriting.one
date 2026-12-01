// 31.6 (и 25.5, 27.8, 28.7, 30.5): ответ кончается выбором «или — или» без выхода.
// Правило «…или что-то другое?» стоит в промпте (ОДИН ВОПРОС), а модель его не
// держит — в случае #31 шесть ходов из шести. Выход дописывает приложение.

const FINAL_QUESTION_RE = /([^.!?…\n]*\?)([\s»")]*)$/;
// Тот же выход, что считает счётчик either_or_end (answerAudit.ts).
const CHOICE_EXIT_RE = /или\s+(?:(?:про|о|об|в|на|с|к)\s+)?(?:что-то|как-то|нечто|ни то|и то|по-другому|иначе|ещё|еще|вообще)|а может/i;

export function addChoiceExit(answer: string): string {
  const m = FINAL_QUESTION_RE.exec(answer);
  if (!m) return answer;
  const question = m[1]!;
  if (!/\sили\s/i.test(question) || CHOICE_EXIT_RE.test(question)) return answer;
  // Вопрос в кавычках — чьи-то слова (может быть, самого человека): их не правим.
  if (/[»"]/.test(m[2]!)) return answer;
  const head = answer.slice(0, m.index);
  return `${head}${question.slice(0, -1).replace(/[\s,—–-]+$/, '')} — или что-то другое?${m[2]}`;
}
