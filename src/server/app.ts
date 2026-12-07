import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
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
  /** 콘솔 출력 (시험에서는 끈다) */
  log?: (line: string) => void;
};

export type RunningApp = { localUrl: string; publicPort: number; localAddress: string; publicAddress: string; stop: () => Promise<void> };

const listenOn = (server: http.Server, port: number) => new Promise<AddressInfo>((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => resolve(server.address() as AddressInfo));
});

const closeServer = (server: http.Server) => new Promise<void>((resolve) => {
  server.closeAllConnections();
  server.close(() => resolve());
});

/** 서버 두 개(로컬·외부 전용)와 터널을 켠다. 돌려준 stop() 이 전부 정리한다. */
export async function startApp(config: AppConfig, opts: StartOptions = {}): Promise<RunningApp> {
  const log = opts.log ?? ((line: string) => console.log(line));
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
  const publicBound = await listenOn(publicServer, opts.port === 0 ? 0 : await findFreePort(port + 1));
  const publicPort = publicBound.port;
  const tunnelManager = new TunnelManager({
    command: opts.cloudflaredPath ?? (() => findCloudflared(config.dataDir)),
    targetPort: publicPort,
    onChange: (state) => {
      hub.publish(GLOBAL, { type: 'tunnel.updated', tunnel: state });
      const label = { off: '꺼짐', starting: '연결 중', on: '켜짐', error: '오류' }[state.state];
      log(`외부 주소: ${label}${state.url ? ` ${state.url}` : ''}${state.error ? ` (${state.error})` : ''}`);
    },
    spawn: opts.spawn,
  });
  const tunnel = createTunnelControl(config.dataDir, tunnelManager, opts.installCloudflared ?? installCloudflared);

  const server = http.createServer(createApp({ store, hub, runs, adapters, publicDir, baseUrl, tunnel, onAgentMessage }));
  let localBound: AddressInfo;
  try {
    localBound = await listenOn(server, port);
    localPort = localBound.port;
  } catch (err) {
    await closeServer(publicServer);
    store.close();
    throw err;
  }
  writeInstanceLock(config.dataDir, localPort);

  const connected = Object.keys(adapters);
  log(`SeenIt이 열렸습니다: ${baseUrl()}`);
  log(connected.length ? `연결된 AI 회사: ${connected.join(', ')}` : '⚠️ 연결된 AI가 없습니다. .env 파일에 API 키를 넣고 다시 실행하세요.');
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
  return { localUrl: baseUrl(), publicPort, localAddress: localBound.address, publicAddress: publicBound.address, stop };
}

export function openBrowser(url: string) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args as string[], { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
  } catch { /* 브라우저를 못 열어도 주소는 콘솔에 있다 */ }
}
