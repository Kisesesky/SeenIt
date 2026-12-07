import { test, expect, afterEach, vi } from 'vitest';
import { spawn as realSpawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TunnelManager, createTunnelControl, type TunnelStatus } from '../src/server/tunnel/tunnel.js';
import { CLOUDFLARED_ASSETS, findCloudflared, installCloudflared } from '../src/server/tunnel/cloudflared.js';

const log = () => {};
const FAKE = path.resolve('tests/fixtures/fake-cloudflared.mjs');
const managers: TunnelManager[] = [];
afterEach(() => { managers.splice(0).forEach((m) => m.stop()); });

function tunnelWith(mode: string, extra: { urlTimeoutMs?: number; command?: () => string | null } = {}) {
  const children: ChildProcess[] = [];
  const changes: TunnelStatus[] = [];
  const args: string[][] = [];
  const spawn = ((_cmd: string, a: string[], o: object) => {
    args.push(a);
    const child = realSpawn(process.execPath, [FAKE, ...a], { ...o, env: { ...process.env, FAKE_MODE: mode } });
    children.push(child);
    return child;
  }) as unknown as typeof realSpawn;
  const manager = new TunnelManager({ command: extra.command ?? (() => 'cloudflared'), targetPort: 4999, onChange: (s) => changes.push(s), spawn, urlTimeoutMs: extra.urlTimeoutMs });
  managers.push(manager);
  const alive = (c: ChildProcess) => c.exitCode === null && c.signalCode === null;
  return Object.assign(manager, { changes, args, childAlive: () => children.some(alive), children });
}

const waitFor = async (cond: () => boolean) => { for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 50)); };

test('start finds the trycloudflare url', async () => {
  const t = tunnelWith('url');
  expect(await t.start()).toMatchObject({ state: 'on', url: 'https://abc-def.trycloudflare.com', error: null });
  expect(t.args[0]).toEqual(['tunnel', '--no-autoupdate', '--url', 'http://127.0.0.1:4999']);
  t.stop();
});

test('no url within the timeout → error and the process is killed', async () => {
  const t = tunnelWith('silent', { urlTimeoutMs: 200 });
  expect(await t.start()).toMatchObject({ state: 'error', error: '외부 주소를 받지 못했습니다 (30초)' });
  await waitFor(() => !t.childAlive());
  expect(t.childAlive()).toBe(false);
});

test('unexpected exit is retried once, then error', async () => {
  const t = tunnelWith('die-after-url');
  await t.start();
  await waitFor(() => t.status().state === 'error');
  expect(t.changes.map((s) => s.state)).toEqual(['starting', 'on', 'starting', 'on', 'error']);
  expect(t.children).toHaveLength(2);
});

test('stop kills the child process and does not retry', async () => {
  const t = tunnelWith('url');
  await t.start();
  t.stop();
  await waitFor(() => !t.childAlive());
  expect(t.childAlive()).toBe(false);
  expect(t.status()).toMatchObject({ state: 'off', url: null });
  await new Promise((r) => setTimeout(r, 300));
  expect(t.children).toHaveLength(1);
  expect(t.status().state).toBe('off');
});

test('start while already on resolves immediately', async () => {
  const t = tunnelWith('url');
  await t.start();
  expect(await Promise.race([t.start(), new Promise((r) => setTimeout(() => r('hang'), 1000))])).toMatchObject({ state: 'on' });
  expect(t.children).toHaveLength(1);
});

test('stop during install prevents the start afterwards', async () => {
  let command: string | null = null;
  const t = tunnelWith('url', { command: () => command });
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const control = createTunnelControl('/unused', t, async () => { await gate; command = 'cloudflared'; return 'cloudflared'; });
  const starting = control.start({ install: true });
  await new Promise((r) => setTimeout(r, 50));
  control.stop();
  release();
  expect(await starting).toMatchObject({ state: 'off', url: null });
  expect(t.children).toHaveLength(0);
});

test('missing command → needsInstall', async () => {
  const t = tunnelWith('url', { command: () => null });
  expect(await t.start()).toMatchObject({ state: 'off', needsInstall: true });
  expect(t.children).toHaveLength(0);
});

test('control installs only when allowed, then starts', async () => {
  let command: string | null = null;
  const t = tunnelWith('url', { command: () => command });
  let installs = 0;
  const control = createTunnelControl('/unused', t, async () => { installs++; command = 'cloudflared'; return 'cloudflared'; });
  expect(await control.start({})).toMatchObject({ needsInstall: true });
  expect(installs).toBe(0);
  expect(await control.start({ install: true })).toMatchObject({ state: 'on' });
  expect(installs).toBe(1);
  control.stop();
});

test('install verifies sha256 and rejects a bad download', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seenit-cf-'));
  const bad = (async () => new Response(Buffer.from('not cloudflared'))) as unknown as typeof fetch;
  await expect(installCloudflared(dir, { fetch: bad, platformKey: 'linux-x64' })).rejects.toThrow('받은 파일이 올바르지 않습니다');
  expect(findCloudflared(dir, { PATH: '' })).toBeNull();
  expect(fs.readdirSync(path.join(dir, 'tools'))).toEqual([]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('install places a verified file and findCloudflared sees it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seenit-cf-'));
  const body = Buffer.from('#!/bin/sh\necho hi\n');
  const assets = { 'linux-x64': { file: 'cloudflared-linux-amd64', sha256: crypto.createHash('sha256').update(body).digest('hex') } };
  try {
    const ok = (async () => new Response(body)) as unknown as typeof fetch;
    const installed = await installCloudflared(dir, { fetch: ok, platformKey: 'linux-x64', assets });
    expect(installed).toBe(path.join(dir, 'tools', 'cloudflared'));
    expect(fs.readFileSync(installed)).toEqual(body);
    expect(fs.readdirSync(path.join(dir, 'tools'))).toEqual(['cloudflared']);
    expect(findCloudflared(dir, { PATH: '' })).toBe(process.platform === 'win32' ? null : installed);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('download failure surfaces a Korean error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seenit-cf-'));
  const boom = (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
  await expect(installCloudflared(dir, { fetch: boom, platformKey: 'linux-x64' })).rejects.toThrow('Cloudflare 연결 프로그램을 받지 못했습니다: fetch failed');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('unsupported platform is rejected with a Korean message', async () => {
  await expect(installCloudflared('/unused', { platformKey: 'freebsd-x64' })).rejects.toThrow('이 컴퓨터에서는 자동 설치를 지원하지 않습니다');
});

// ---- 앱 시작·종료와 터널 API ----
import type { AddressInfo } from 'node:net';
import { startApp } from '../src/server/app.js';

test('startApp: tunnel API, localhost-only public server, and stop() kills the tunnel child', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seenit-app-'));
  const children: ChildProcess[] = [];
  const spawn = ((_c: string, a: string[], o: object) => {
    const child = realSpawn(process.execPath, [FAKE, ...a], { ...o, env: { ...process.env, FAKE_MODE: 'url' } });
    children.push(child);
    return child;
  }) as unknown as typeof realSpawn;
  const config = { baseDir: dataDir, dataDir, keys: {}, port: 0 };
  const app = await startApp(config, { port: 0, log, spawn, cloudflaredPath: () => 'cloudflared' });
  const call = (p: string, body?: unknown) => fetch(app.localUrl + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.json());
  try {
    expect(await call('/api/tunnel')).toMatchObject({ state: 'off', url: null });
    expect(await call('/api/tunnel/start', {})).toMatchObject({ state: 'on', url: 'https://abc-def.trycloudflare.com' });
    expect(children[0]?.spawnargs.join(' ')).toContain(`--url http://127.0.0.1:${app.publicPort}`);
    expect((await call('/api/rooms/main/state')).externalUrl).toBe('https://abc-def.trycloudflare.com');
    // 외부 전용 서버: health 만 열려 있고 방 목록은 없다
    const pub = `http://127.0.0.1:${app.publicPort}`;
    expect(await (await fetch(`${pub}/api/health`)).json()).toEqual({ ok: true });
    expect((await fetch(`${pub}/api/rooms`)).status).toBe(404);
    expect(await call('/api/tunnel/stop', {})).toMatchObject({ state: 'off' });
    expect(await call('/api/tunnel/start', {})).toMatchObject({ state: 'on' });
  } finally {
    await app.stop();
  }
  await waitFor(() => children.every((c) => c.exitCode !== null || c.signalCode !== null));
  expect(children.every((c) => c.exitCode !== null || c.signalCode !== null)).toBe(true);

  // tunnel.enabled 가 켜진 채 끝났으므로 다시 시작하면 저절로 켜진다
  const again = await startApp(config, { port: 0, log, spawn, cloudflaredPath: () => 'cloudflared' });
  try {
    await waitFor(() => children.length === 3);
    for (let i = 0; i < 100; i++) { if ((await (await fetch(`${again.localUrl}/api/tunnel`)).json()).state === 'on') break; await new Promise((r) => setTimeout(r, 50)); }
    expect((await (await fetch(`${again.localUrl}/api/tunnel`)).json()).state).toBe('on');
  } finally {
    await again.stop();
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('startApp: the public server listens on 127.0.0.1 only', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seenit-app-'));
  const net = await import('node:net');
  const app = await startApp({ baseDir: dataDir, dataDir, keys: {}, port: 0 }, { port: 0, log, cloudflaredPath: () => null });
  try {
    expect(app.publicAddress).toBe('127.0.0.1');
    expect(app.localAddress).toBe('127.0.0.1');
    // 바깥 인터페이스(0.0.0.0 이 아닌 모든 주소)로는 닫혀 있어야 하므로, 같은 포트에 127.0.0.1 로 또 열 수 없다
    const probe = net.createServer();
    await expect(new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(app.publicPort, '127.0.0.1', () => resolve(null)); })).rejects.toThrow(/EADDRINUSE/);
    const other = Object.values(os.networkInterfaces()).flat().find((i) => i && !i.internal && i.family === 'IPv4');
    if (other) await expect(fetch(`http://${other.address}:${app.publicPort}/api/health`, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
  } finally {
    await app.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('startApp without a log option prints to console.log', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seenit-app-'));
  const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
  try {
    const app = await startApp({ baseDir: dataDir, dataDir, keys: {}, port: 0 }, { port: 0, cloudflaredPath: () => null });
    try {
      expect(spy).toHaveBeenCalledWith(expect.stringContaining('SeenIt이 열렸습니다'));
      expect((await fetch(`${app.localUrl}/api/health`)).status).toBe(200);
    } finally { await app.stop(); }
  } finally {
    spy.mockRestore();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
