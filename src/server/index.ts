import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import type { AppConfig } from './config.js';

type StartOptions = {
  openBrowser?: boolean;
  /** 시험용: cloudflared 대신 쓸 프로세스 시작 함수 */
  spawn?: typeof import('node:child_process').spawn;
  installCloudflared?: (dataDir: string) => Promise<string>;
  /** 시험용: 시작 포트를 직접 정한다 (0이면 운영체제가 고른다) */
  port?: number;
  cloudflaredPath?: () => string | null;
};

export type RunningApp = { localUrl: string; publicPort: number; stop: () => Promise<void> };

const listenOn = (server: http.Server, port: number) => new Promise<number>((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
});

const closeServer = (server: http.Server) => new Promise<void>((resolve) => {
  server.closeAllConnections();
  server.close(() => resolve());
});

/** 서버 두 개(로컬·외부 전용)와 터널을 켠다. 돌려준 stop() 이 전부 정리한다. */
export async function startApp(config: AppConfig, opts: StartOptions = {}): Promise<RunningApp> {
  const { findFreePort, isSea, writeInstanceLock, removeInstanceLock } = await import('./config.js');
  const { openStore } = await import('./db.js');
  const { EventHub, GLOBAL } = await import('./events.js');
  const { RunManager } = await import('./orchestrator/runManager.js');
  const { AutoReplyScheduler } = await import('./orchestrator/autoReply.js');
  const { createAdapters } = await import('./adapters/registry.js');
  const { createApp } = await import('./http/api.js');
  const { createPublicApp } = await import('./http/publicServer.js');
  const { TunnelManager, createTunnelControl } = await import('./tunnel/tunnel.js');
  const { findCloudflared, installCloudflared } = await import('./tunnel/cloudflared.js');

  const store = openStore(path.join(config.dataDir, 'seenit.db'));
  store.markInterruptedRuns();
  store.ensureRoom('main');
  const hub = new EventHub();
  const runs = new RunManager(store, hub);
  const adapters = createAdapters(config.keys);
  const port = opts.port ?? await findFreePort(config.port);
  let localPort = port;
  const baseUrl = () => `http://127.0.0.1:${localPort}`;
  const publicDir = isSea() ? null : path.join(config.baseDir, 'public');

  // 자동 답하기는 하나만 만들어 두 서버가 함께 쓴다
  const autoReply = new AutoReplyScheduler({ store, hub, adapters, runs });
  const onAgentMessage = (roomId: string) => autoReply.onAgentMessage(roomId);

  // 외부 전용 서버는 반드시 127.0.0.1 에만 연다. cloudflared 가 유일한 통로여야 cf-connecting-ip 를 믿을 수 있다.
  const publicServer = http.createServer(createPublicApp({ store, hub, publicUrl: () => tunnel.status().url, onAgentMessage }));
  const publicPort = await listenOn(publicServer, opts.port === 0 ? 0 : await findFreePort(port + 1));
  const tunnelManager = new TunnelManager({
    command: opts.cloudflaredPath ?? (() => findCloudflared(config.dataDir)),
    targetPort: publicPort,
    onChange: (state) => {
      hub.publish(GLOBAL, { type: 'tunnel.updated', tunnel: state });
      const label = { off: '꺼짐', starting: '연결 중', on: '켜짐', error: '오류' }[state.state];
      console.log(`외부 주소: ${label}${state.url ? ` ${state.url}` : ''}${state.error ? ` (${state.error})` : ''}`);
    },
    spawn: opts.spawn,
  });
  const tunnel = createTunnelControl(config.dataDir, tunnelManager, opts.installCloudflared ?? installCloudflared);

  const server = http.createServer(createApp({ store, hub, runs, adapters, publicDir, baseUrl, tunnel, onAgentMessage }));
  try {
    localPort = await listenOn(server, port);
  } catch (err) {
    await closeServer(publicServer);
    store.close();
    throw err;
  }
  writeInstanceLock(config.dataDir, localPort);

  const connected = Object.keys(adapters);
  console.log(`SeenIt이 열렸습니다: ${baseUrl()}`);
  console.log(connected.length ? `연결된 AI 회사: ${connected.join(', ')}` : '⚠️ 연결된 AI가 없습니다. .env 파일에 API 키를 넣고 다시 실행하세요.');
  if (opts.openBrowser) openBrowser(baseUrl());
  if (store.getSetting('tunnel.enabled') === '1') void tunnel.start({});

  const onExit = () => tunnel.stop();
  process.on('exit', onExit);
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    process.off('exit', onExit);
    tunnel.stop();
    removeInstanceLock(config.dataDir);
    await Promise.all([closeServer(server), closeServer(publicServer)]);
    store.close();
  };
  return { localUrl: baseUrl(), publicPort, stop };
}

async function main() {
  const require = createRequire(import.meta.url ?? __filename);
  try {
    require('node:sqlite');
  } catch {
    console.error('이 프로그램은 Node.js 22 이상이 필요합니다. https://nodejs.org 에서 Node.js 22(LTS) 최신 버전으로 업데이트하세요.');
    process.exit(1);
  }
  const { loadConfig, ensureEnvFile, findRunningInstance } = await import('./config.js');

  const config = loadConfig();
  if (ensureEnvFile(config.baseDir)) {
    console.log(`API 키를 넣을 파일을 만들었습니다: ${path.join(config.baseDir, '.env')}`);
    console.log('이 파일을 메모장(또는 텍스트 편집기)으로 열어 키를 넣고, 프로그램을 다시 실행하세요.');
  }
  const running = await findRunningInstance(config.dataDir);
  if (running) {
    console.log(`SeenIt이 이미 실행 중입니다: ${running}`);
    console.log('브라우저에서 그 창을 엽니다. 이 창은 닫아도 됩니다.');
    if (process.env.NO_BROWSER !== '1') openBrowser(running);
    return;
  }
  const app = await startApp(config, { openBrowser: process.env.NO_BROWSER !== '1' });
  console.log('끝내려면 이 창을 닫거나 Ctrl+C 를 누르세요.');
  const shutdown = () => { void app.stop().finally(() => process.exit(0)); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function openBrowser(url: string) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args as string[], { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch { /* 브라우저를 못 열어도 주소는 콘솔에 있다 */ }
}

// 시험에서 불러올 때는 main 을 실행하지 않는다
if (!process.env.VITEST) main().catch((err) => { console.error('시작하지 못했습니다:', err); process.exit(1); });
