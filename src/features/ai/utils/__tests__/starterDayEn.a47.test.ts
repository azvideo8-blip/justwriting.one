// Дейлик 09.12-3 (Н-5): кнопка дня в английском интерфейсе шла без окна. Мутация: убрать
// dayStarterEn — красный. Подпись берётся из переводов: смена текста кнопки тоже красный.
import { describe, it, expect } from 'vitest';
import { parseTemporalQuery } from '@/features/ai/utils/temporalQueryParser';
import { aiTranslations } from '@/shared/i18n/translations/ai';

describe('аудит 0.11.47: кнопка дня в английском интерфейсе', () => {
  it('подпись en кнопки даёт окно сегодняшнего дня', () => {
    const label = (aiTranslations as Record<string, { en: string }>).ai_starter_day!.en;
    expect(parseTemporalQuery(label)).toMatchObject({ type: 'dateRange' });
  });
});
