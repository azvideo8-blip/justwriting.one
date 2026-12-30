// Локальное распознавание речи (tinyasr): файлы движка и модели кладутся в
// public/asr/ перед сборкой. В git их нет (37 МБ), версия закреплена коммитом,
// каждый файл сверяется по SHA-256 — подменённый или битый файл валит сборку.
// Люди качают их с нашего сервера, а не с GitHub (решение владельца 30.12).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const COMMIT = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84'; // dkaraush/tinyasr, Apache-2.0
const FILES = {
  'web/tinyasr.wasm': 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7',
  'web/tinyasr-relaxed.wasm': '02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d',
  'models/en-ru-uk.tzf.gz': '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53',
  'models/silero_vad.onnx.gz': '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
  'models/tinypar.tpar.gz': 'e8b35212b43fd673de7fd86ced813fe44a2b126132a52b1c394d227e04917f4c',
};
const OUT = join(import.meta.dirname, '../public/asr');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

mkdirSync(OUT, { recursive: true });
for (const [src, want] of Object.entries(FILES)) {
  const dest = join(OUT, src.split('/').pop());
  if (existsSync(dest) && sha(readFileSync(dest)) === want) continue;
  const url = `https://raw.githubusercontent.com/dkaraush/tinyasr/${COMMIT}/${src}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch-asr: ${url} → ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha(buf);
  if (got !== want) throw new Error(`fetch-asr: ${src} sha256 ${got}, ожидался ${want}`);
  writeFileSync(dest, buf);
  console.error(`fetch-asr: ${src} (${(buf.length / 1e6).toFixed(1)} MB)`);
}
