/**
 * Расхождение с часами сервера по заголовку `Date` ответа на `/health` (важен только
 * заголовок: на проде запрос отвечает статикой nginx, а проксирование `/health` не настроено). Замер по
 * токену здесь не помогает: часы ушли, пока приложение было закрыто, — сохранённый
 * замер либо старый, либо нулевой, а свежего токена уже не будет.
 * null — «не знаю» (нет сети, нет заголовка).
 * Читают: предложение стереть потерянную сессию и авточистка корзины (SYS-1 R4).
 */
export async function serverClockSkewSec(): Promise<number | null> {
  try {
    const res = await fetch('/health', { cache: 'no-store', signal: AbortSignal.timeout(5_000) });
    // Дейлик 05.11: чужой ответ (портал входа в сеть, прокси) — не наш сервер, его часам не верим.
    if (!res.ok) return null;
    const serverMs = Date.parse(res.headers.get('date') ?? '');
    return Number.isFinite(serverMs) ? Math.round((Date.now() - serverMs) / 1000) : null;
  } catch {
    return null;
  }
}
