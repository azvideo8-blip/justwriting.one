// Ревью 0.11.63: сбой воркера, пришедший, когда записи уже нет (отмена во время
// первой загрузки модели), гасит движок. Иначе воркер с failed молча глотал
// следующую запись: человек говорил, а через 180 с — «не расслышали».
// Мутация: обработка error только через owner (как до правки) → E1 красный.
import { describe, it, expect, vi } from 'vitest';

class FakeWorker {
  static last: FakeWorker | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  posted: unknown[] = [];
  terminated = false;
  constructor() { FakeWorker.last = this; }
  postMessage(m: unknown) { this.posted.push(m); }
  terminate() { this.terminated = true; }
}

describe('TinyAsrRecognition: сбой воркера без записи', () => {
  it('E1: отмена, потом сбой загрузки — движок выключен, воркер снят', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal('AudioWorkletNode', function AudioWorkletNode() {});
    vi.stubGlobal('DecompressionStream', function DecompressionStream() {});
    vi.stubGlobal('AudioContext', class { close() { return Promise.resolve(); } });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => new Promise(() => {}) },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { TinyAsrRecognition, localAsrSupported } = await import('../TinyAsrRecognition');
    expect(localAsrSupported()).toBe(true);

    const rec = new TinyAsrRecognition();
    const onerror = vi.fn();
    rec.onerror = onerror;
    rec.start();
    rec.abort();
    const w = FakeWorker.last!;
    w.onmessage!({ data: { type: 'error', message: 'en-ru-uk.tzf.gz: 503' } });

    expect(localAsrSupported()).toBe(false);
    expect(w.terminated).toBe(true);
    expect(onerror).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
