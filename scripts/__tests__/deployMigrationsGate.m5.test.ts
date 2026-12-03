// M5 (пентест 02.12): ворота журнала миграций в deploy.yml были выключены
// (`if: false`) — выкатка могла уехать против схемы, которой на проде нет.
// Тест исполняет сам шаг из deploy.yml с подменённым SSH: включён ли он и
// останавливает ли выкатку на неприменённой миграции, пустом ответе и отказе SSH.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';

type Step = { id?: string; if?: string; run?: string };
const wf = parse(readFileSync('.github/workflows/deploy.yml', 'utf8')) as { jobs: Record<string, { env?: Record<string, string>; steps: Step[] }> };
// Дейлик 03.12 Н-5: адрес сервера — в env джобы; шаг под `set -u` их требует.
const jobEnv = Object.fromEntries(Object.values(wf.jobs).flatMap(j => Object.keys(j.env ?? {})).map(k => [k, 'x']));
const gate = Object.values(wf.jobs).flatMap(j => j.steps).find(s => s.id === 'migrations_gate');
const files = readdirSync('supabase/migrations').filter(f => /^\d.*\.sql$/.test(f)).sort();

function runGate(sshBody: string): { code: number; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'jw-m5-'));
  const ssh = join(dir, 'ssh');
  writeFileSync(ssh, `#!/bin/bash\n${sshBody}\n`);
  chmodSync(ssh, 0o755);
  const script = gate!.run!.replace(/\$\{\{\s*secrets\.[A-Z_]+\s*\}\}/g, 'x');
  const r = spawnSync('bash', ['-c', script], { env: { ...process.env, ...jobEnv, DEPLOY_SSH: ssh }, encoding: 'utf8' });
  return { code: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
}

// EC-9 (исследование 03.12, W-5): тест исполняет bash/symlink/chmod — на Windows без них
// не исполняется (не глушится — идёт в CI ubuntu и на macOS).
describe.skipIf(process.platform === 'win32')('M5: ворота журнала миграций при выкатке', () => {
  it('шаг есть и включён при любом виде выкатки', () => {
    expect(gate?.run).toBeTruthy();
    expect(gate!.if ?? '').not.toMatch(/\bfalse\b/);
    // Ревью 0.11.34: служба говорит по той же схеме — шаг идёт и при `what: api`.
    expect(gate!.if ?? '').not.toMatch(/inputs\.what/);
  });

  it('все миграции применены — выкатка идёт', () => {
    const r = runGate(`printf '%s\\n' ${files.map(f => `'${f}'`).join(' ')}`);
    expect(r.code, r.out).toBe(0);
  });

  it('последняя миграция не применена — стоп с её именем', () => {
    const last = files[files.length - 1]!;
    const r = runGate(`printf '%s\\n' ${files.slice(0, -1).map(f => `'${f}'`).join(' ')}`);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(last);
  });

  it('пустой ответ и отказ SSH — стоп, не «всё применено»', () => {
    expect(runGate('true').code).not.toBe(0);
    expect(runGate('exit 255').code).not.toBe(0);
  });
});
