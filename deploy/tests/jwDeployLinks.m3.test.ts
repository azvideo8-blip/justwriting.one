// Аудит безопасности 02.12 (M-3): `deploy` мог подложить в выкатку цепочку
// «лексически безопасных» ссылок (`--safe-links` проверяет текст каждой), и root
// потом писал через неё (`cp` в `.prev`) — путь к root. check_links из
// deploy/jw-deploy.sh: в бандле клиента ссылок нет вовсе, в службе каждая ссылка
// после разрешения цепочки остаётся внутри копии. Мутация: убрать `case` наружу
// или проверку «клиенту ссылки запрещены» — тест красный.
import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

function check(dir: string, allow: 'yes' | 'no'): { code: number; err: string } {
  const r = spawnSync('bash', ['-c', `JW_DEPLOY_LIB=1 source deploy/jw-deploy.sh; check_links "$1" "$2"`, 'x', dir, allow], { encoding: 'utf8' });
  return { code: r.status ?? -1, err: r.stderr };
}

// Дейлик 03.12 Н-3: jw-deploy исполняется на Linux; на Windows symlink без прав — EPERM.
describe.skipIf(process.platform === 'win32')('M-3: ссылки в выкатке (на Windows не исполняется)', () => {
  it('бандл клиента со ссылкой — отказ', () => {
    const d = mkdtempSync(join(tmpdir(), 'jw-m3-'));
    writeFileSync(join(d, 'index.html'), 'x');
    symlinkSync('index.html', join(d, 'index.html.prev'));
    const r = check(d, 'no');
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('запрещены');
  });

  it('бандл клиента без ссылок — проходит', () => {
    const d = mkdtempSync(join(tmpdir(), 'jw-m3-'));
    mkdirSync(join(d, 'assets'));
    writeFileSync(join(d, 'assets', 'a.js'), 'x');
    expect(check(d, 'no').code).toBe(0);
  });

  it('служба: ссылка .bin внутри дерева — проходит', () => {
    const d = mkdtempSync(join(tmpdir(), 'jw-m3-'));
    mkdirSync(join(d, 'stage', 'node_modules', 'pkg', 'bin'), { recursive: true });
    mkdirSync(join(d, 'stage', 'node_modules', '.bin'));
    writeFileSync(join(d, 'stage', 'node_modules', 'pkg', 'bin', 'cli.js'), 'x');
    symlinkSync('../pkg/bin/cli.js', join(d, 'stage', 'node_modules', '.bin', 'cli'));
    expect(check(d, 'yes').code).toBe(0);
  });

  it('служба: цепочка «безопасных» ссылок наружу — отказ', () => {
    const d = mkdtempSync(join(tmpdir(), 'jw-m3-'));
    mkdirSync(join(d, 'stage'));
    // Каждая ссылка лексически внутри, вместе — выход за дерево.
    symlinkSync('.', join(d, 'stage', 'x'));
    symlinkSync('x/../..', join(d, 'stage', 'up'));
    const r = check(d, 'yes');
    expect(r.code).not.toBe(0);
    expect(r.err).toContain('наружу');
  });
});
