export * from './types';
export { rowToLocalStoreRecord, parseStampedAt } from './providers/index';
import { SupabaseDataProvider } from './supabaseDataProvider';
import { IDataProvider } from './types';
// 0.11.33: запись в облако — одна точка для «тычка» другим устройствам. Модуль тычка
// грузится лениво (useBackgroundSync) и сам вешает обработчик: стартовый кусок не
// тянет ни его, ни Realtime. Черновики не тычут — автосохранение каждые секунды.
let afterWrite: (() => void) | null = null;
export function setAfterCloudWrite(fn: (() => void) | null): void { afterWrite = fn; }
const WRITE_RE = /^(save|delete|update|create|add|clear|rename|remove|replace|syncPush)(?!Draft)/;

function withPoke(base: IDataProvider): IDataProvider {
  const out = { ...base } as unknown as Record<string, unknown>;
  for (const [name, fn] of Object.entries(base)) {
    if (typeof fn !== 'function' || !WRITE_RE.test(name)) continue;
    out[name] = async (...args: unknown[]) => {
      const res = await (fn as (...a: unknown[]) => Promise<unknown>).apply(base, args);
      afterWrite?.();
      return res;
    };
  }
  return out as unknown as IDataProvider;
}

// Export a singleton instance
export const DataProvider: IDataProvider = withPoke(SupabaseDataProvider);
