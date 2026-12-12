// Замеры через Qoder CLI (владелец 12.12): подписка Qoder вместо ключа поставщика.
// Без инструментов агента и с нашим системным промптом — как голый вызов модели.
// CLI принимает одну реплику, поэтому прошлые ходы идут в неё расшифровкой:
// это отличие от чата на проде, где история — отдельные сообщения.
import { execFile } from 'node:child_process';

type Msg = { role: 'user' | 'assistant'; content: string };

export const QODER_MODEL = process.env.QODER_MODEL ?? 'DeepSeek-Flash';

function transcript(messages: Msg[]): string {
  const last = messages[messages.length - 1]!;
  const earlier = messages.slice(0, -1);
  if (earlier.length === 0) return last.content;
  const lines = earlier.map(m => `${m.role === 'user' ? 'Человек' : 'Ты'}: ${m.content}`).join('\n\n');
  return `[Предыдущие реплики этого разговора]\n${lines}\n\n[Новая реплика человека — ответь на неё]\n${last.content}`;
}

function once(system: string, messages: Msg[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('qodercli', [
      '-m', QODER_MODEL, '--no-session-persistence', '--tools', '',
      '--system-prompt', system, '-p', transcript(messages),
    ], { maxBuffer: 4 << 20, timeout: 180_000 }, (err, stdout) => (err ? reject(err) : resolve(stdout.trim())));
  });
}

let active = 0;
const queue: Array<() => void> = [];
const LIMIT = Number(process.env.QODER_CONCURRENCY ?? 4);

/** Ответ модели; три попытки, не больше LIMIT процессов разом. */
export async function qoderAsk(system: string, messages: Msg[]): Promise<{ text: string; cost: number }> {
  if (active >= LIMIT) await new Promise<void>(r => queue.push(r));
  active++;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const text = await once(system, messages);
        if (text) return { text, cost: 0 };
      } catch { /* повтор */ }
      await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
    }
    throw new Error('qodercli не ответил трижды');
  } finally {
    active--;
    queue.shift()?.();
  }
}
