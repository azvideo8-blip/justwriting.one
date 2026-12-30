// tinyasr: слова в текст и события сессии.
// Мутации: `replace` дописывает вместо замены → R1 красный; пробел перед
// слитным словом или после разрыва абзаца → W1/W2 красные.
import { describe, it, expect } from 'vitest';
import { looksLikeAsrFile, applyAsrEvents, asrWordsToText, emptyAsrState } from '../asrText';

const w = (text: string, join?: boolean) => (join ? { text, join } : { text });

describe('asrWordsToText', () => {
  it('W1: слова через пробел, слитное — без пробела', () => {
    expect(asrWordsToText([w('Сегодня'), w('утром'), w('-то', true), w('тихо.')])).toBe('Сегодня утром-то тихо.');
  });
  it('W2: разрыв абзаца без пробелов вокруг', () => {
    expect(asrWordsToText([w('Первый.'), w('\n\n'), w('Второй.')])).toBe('Первый.\n\nВторой.');
  });
  it('W3: пусто — пустая строка', () => {
    expect(asrWordsToText([])).toBe('');
  });
});

describe('applyAsrEvents', () => {
  it('C1: commit дописывает и сбрасывает черновик, partial — только черновик', () => {
    let s = applyAsrEvents(emptyAsrState(), [{ type: 'partial', open: [w('при')], tail: [] }]);
    expect(s).toEqual({ committed: [], pending: [w('при')] });
    s = applyAsrEvents(s, [{ type: 'commit', words: [w('Привет.')] }, { type: 'eou' }]);
    expect(s).toEqual({ committed: [w('Привет.')], pending: [] });
    s = applyAsrEvents(s, [{ type: 'partial', open: [w('как')], tail: [w('дела')] }]);
    expect(asrWordsToText(s.committed)).toBe('Привет.');
    expect(asrWordsToText(s.pending)).toBe('как дела');
  });
  it('R1: replace переписывает всё закреплённое, а не добавляет', () => {
    let s = applyAsrEvents(emptyAsrState(), [{ type: 'commit', words: [w('Пошёл'), w('в'), w('парк')] }]);
    s = applyAsrEvents(s, [{ type: 'replace', words: [w('Пошёл'), w('в'), w('парк.')] }]);
    expect(asrWordsToText(s.committed)).toBe('Пошёл в парк.');
  });
});

// Ревью 0.11.63: на отсутствующий /asr/* nginx отдаёт index.html с 200 — в кэш не кладём.
// Мутация: `looksLikeAsrFile` всегда true → V1 красный.
describe('looksLikeAsrFile', () => {
  const bytes = (...b: number[]) => new Uint8Array(b).buffer;
  const html = new TextEncoder().encode('<!doctype html><html>').buffer;
  it('V1: страница вместо файла не годится — по типу и по байтам', () => {
    expect(looksLikeAsrFile('en-ru-uk.tzf.gz', html, 'text/html; charset=utf-8')).toBe(false);
    expect(looksLikeAsrFile('en-ru-uk.tzf.gz', html, null)).toBe(false);
    expect(looksLikeAsrFile('tinyasr.wasm', html, 'application/octet-stream')).toBe(false);
    expect(looksLikeAsrFile('tinyasr.wasm', bytes(0x1f, 0x8b, 0, 0), 'application/wasm')).toBe(false);
  });
  it('V2: настоящие файлы годятся, в том числе уже распакованный .gz', () => {
    expect(looksLikeAsrFile('tinyasr.wasm', bytes(0x00, 0x61, 0x73, 0x6d, 1), 'application/wasm')).toBe(true);
    expect(looksLikeAsrFile('silero_vad.onnx.gz', bytes(0x1f, 0x8b, 8, 0), 'application/gzip')).toBe(true);
    expect(looksLikeAsrFile('tinypar.tpar.gz', bytes(0x54, 0x50, 0x41, 0x52), 'application/octet-stream')).toBe(true);
  });
});
