import { test, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net, { type AddressInfo } from 'node:net';
import { loadConfig, findFreePort } from '../src/server/config.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-cfg-'));
const servers: net.Server[] = [];
afterEach(() => { servers.splice(0).forEach((s) => s.close()); });

function listen(port = 0): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer().listen(port, '127.0.0.1', () => resolve((s.address() as AddressInfo).port));
    servers.push(s);
  });
}

test('keys come from env and empty values are ignored', () => {
  const c = loadConfig({ baseDir: tmp, env: { ANTHROPIC_API_KEY: 'sk-a', OPENAI_API_KEY: '' } });
  expect(c.keys).toEqual({ anthropic: 'sk-a' });
  expect(c.dataDir).toBe(path.join(tmp, 'data'));
  expect(c.port).toBe(4317);
});

test('reads .env file in baseDir, env argument wins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-env-'));
  fs.writeFileSync(path.join(dir, '.env'), 'XAI_API_KEY=x-from-file\nGEMINI_API_KEY=g-file\nPORT=5000\n');
  const c = loadConfig({ baseDir: dir, env: { GEMINI_API_KEY: 'g-env' } });
  expect(c.keys).toEqual({ xai: 'x-from-file', google: 'g-env' });
  expect(c.port).toBe(5000);
});

test('SEENIT_DATA_DIR overrides data dir', () => {
  const c = loadConfig({ baseDir: tmp, env: { SEENIT_DATA_DIR: '/x/y' } });
  expect(c.dataDir).toBe('/x/y');
});

test('findFreePort skips a busy port', async () => {
  const p = await listen();
  const free = await findFreePort(p);
  expect(free).toBeGreaterThan(p);
});

test('findFreePort throws when all attempts busy', async () => {
  const p = await listen();
  await expect(findFreePort(p, 1)).rejects.toThrow('사용할 수 있는 포트가 없습니다');
});

test('ensureEnvFile creates .env from template once and reports it', async () => {
  const { ensureEnvFile } = await import('../src/server/config.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-ensure-'));
  expect(ensureEnvFile(dir)).toBe(true);
  expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).toContain('ANTHROPIC_API_KEY=');
  fs.writeFileSync(path.join(dir, '.env'), 'ANTHROPIC_API_KEY=mine');
  expect(ensureEnvFile(dir)).toBe(false);
  expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).toBe('ANTHROPIC_API_KEY=mine');
});

test('instance lock: live instance is reported, dead one is ignored', async () => {
  const { writeInstanceLock, readInstanceLock, isProcessAlive } = await import('../src/server/config.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-lock-'));
  expect(readInstanceLock(dir)).toBeNull();
  writeInstanceLock(dir, 4321);
  expect(readInstanceLock(dir)).toEqual({ pid: process.pid, port: 4321 });
  expect(isProcessAlive(process.pid)).toBe(true);
  expect(isProcessAlive(999999)).toBe(false);
  fs.writeFileSync(path.join(dir, 'instance.json'), 'garbage');
  expect(readInstanceLock(dir)).toBeNull();
});

test('.env key is used when the shell has the same variable set to empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-envwin-'));
  fs.writeFileSync(path.join(dir, '.env'), 'OPENAI_API_KEY=from-file\n');
  expect(loadConfig({ baseDir: dir, env: { OPENAI_API_KEY: '' } }).keys).toEqual({ openai: 'from-file' });
});
