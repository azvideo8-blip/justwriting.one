// Аудит 03.12 обл. 7 (подозрение 2): вставка диктовки при открытом окне «Завершить»
// снимала паузу — таймер шёл, пока окно открыто. Пауза окна остаётся; пауза человека —
// снимается вставкой, как буквой. Мутация: снять проверку finishHoldsPause — красный.
import { describe, it, expect, afterEach } from 'vitest';
import { appendDictation, setFinishHoldsPause } from '../appendDictation';
import { useContentStore } from '../../store/useContentStore';
import { useTimerStore } from '../../store/useTimerStore';

function pausedWithText() {
  useContentStore.setState({ content: 'текст', wordCount: 1 });
  useTimerStore.setState({ status: 'paused' });
}

describe('вставка диктовки и пауза', () => {
  afterEach(() => setFinishHoldsPause(false));

  it('окно «Завершить» открыто — пауза остаётся, текст вставлен', () => {
    pausedWithText();
    setFinishHoldsPause(true);
    appendDictation('сказанное');
    expect(useTimerStore.getState().status).toBe('paused');
    expect(useContentStore.getState().content).toContain('сказанное');
  });

  it('КОНТРОЛЬ: пауза человека — вставка возобновляет сессию', () => {
    pausedWithText();
    appendDictation('сказанное');
    expect(useTimerStore.getState().status).toBe('writing');
  });
});
