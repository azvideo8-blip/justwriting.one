import { z } from 'zod';
import { DAILY_LIMIT, ADMIN_DAILY_LIMIT, REASONING_DAILY_LIMIT } from './pure';
import { AiError, type AiContext } from '../../src/shared/ai/context.js';

// AUDIT-part3 3: источник истины по дневной квоте для САМОГО пользователя.
// До этого клиент считал вызовы локально (localStorage) и никогда не
// сверялся с сервером — счётчик расходился после restore/второй вкладки.
// getAIUsageStats не подходит: он admin-only.
// Лимиты берутся из pure.ts, не из env напрямую: один источник с
// checkDailyLimit, иначе клиентская заглушка и сервер разойдутся.

const inputSchema = z.object({}).passthrough();

export async function getAiQuotaLogic(ctx: AiContext, uid: string, data: unknown): Promise<unknown> {
  if (!inputSchema.safeParse(data ?? {}).success) {
    throw new AiError('invalid-argument', 'Invalid arguments.');
  }
  const { used, reasoningUsed } = await ctx.getDailyLimitCount(uid);
  // Сбой чтения роли — ошибка запроса, а не лимит обычного человека для админа.
  const isAdmin = await ctx.readIsAdmin(uid);
  return {
    used,
    limit: isAdmin ? ADMIN_DAILY_LIMIT : DAILY_LIMIT,
    reasoningUsed: reasoningUsed ?? 0,
    reasoningLimit: REASONING_DAILY_LIMIT,
    date: new Date().toISOString().slice(0, 10),
  };
}
