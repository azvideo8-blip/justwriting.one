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

function stubBrowser() {
  vi.stubGlobal('Worker', FakeWorker);
  vi.stubGlobal('AudioWorkletNode', function AudioWorkletNode() {});
  vi.stubGlobal('DecompressionStream', function DecompressionStream() {});
  vi.stubGlobal('AudioContext', class { close() { return Promise.resolve(); } });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: () => new Promise(() => {}) },
  });
}

// Аудит 0.11.63 (Qoder, Н-2): первая загрузка дольше 180 с — страховка остановки
// выбрасывала сказанное. Мутация: геттер всегда 180_000 → D1 красный.
describe('TinyAsrRecognition: страховка остановки ждёт загрузку модели', () => {
  it('D1: пока модель качается — 15 минут, после ready — 180 с', async () => {
    vi.resetModules();
    stubBrowser();
    const { TinyAsrRecognition } = await import('../TinyAsrRecognition');
    const rec = new TinyAsrRecognition();
    rec.onerror = vi.fn();
    rec.start();
    expect(rec.stopWatchdogMs).toBe(180_000);
    FakeWorker.last!.onmessage!({ data: { type: 'downloading' } });
    expect(rec.stopWatchdogMs).toBe(900_000);
    FakeWorker.last!.onmessage!({ data: { type: 'ready' } });
    expect(rec.stopWatchdogMs).toBe(180_000);
    vi.unstubAllGlobals();
  });
});

describe('TinyAsrRecognition: сбой воркера без записи', () => {
  it('E1: отмена, потом сбой загрузки — движок выключен, воркер снят', async () => {
    vi.resetModules();
    stubBrowser();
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
