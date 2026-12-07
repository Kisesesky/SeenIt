import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';

async function main() {
  const require = createRequire(import.meta.url ?? __filename);
  try {
    require('node:sqlite');
  } catch {
    console.error('이 프로그램은 Node.js 22 이상이 필요합니다. https://nodejs.org 에서 Node.js 22(LTS) 최신 버전으로 업데이트하세요.');
    process.exit(1);
  }
  const { loadConfig, findFreePort, isSea, ensureEnvFile, findRunningInstance, writeInstanceLock, removeInstanceLock } = await import('./config.js');
  const { openStore } = await import('./db.js');
  const { EventHub } = await import('./events.js');
  const { RunManager } = await import('./orchestrator/runManager.js');
  const { createAdapters } = await import('./adapters/registry.js');
  const { createApp } = await import('./http/api.js');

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
  const store = openStore(path.join(config.dataDir, 'seenit.db'));
  store.markInterruptedRuns();
  store.ensureRoom('main');
  const hub = new EventHub();
  const runs = new RunManager(store, hub);
  const adapters = createAdapters(config.keys);
  const port = await findFreePort(config.port);
  const baseUrl = `http://127.0.0.1:${port}`;
  const publicDir = isSea() ? null : path.join(config.baseDir, 'public');

  const server = http.createServer(createApp({ store, hub, runs, adapters, publicDir, baseUrl: () => baseUrl, externalUrl: () => null }));
  server.on('error', (err) => {
    console.error(`서버를 열지 못했습니다: ${(err as Error).message}`);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    writeInstanceLock(config.dataDir, port);
    const connected = Object.keys(adapters);
    console.log(`SeenIt이 열렸습니다: ${baseUrl}`);
    console.log(connected.length ? `연결된 AI 회사: ${connected.join(', ')}` : '⚠️ 연결된 AI가 없습니다. .env 파일에 API 키를 넣고 다시 실행하세요.');
    console.log('끝내려면 이 창을 닫거나 Ctrl+C 를 누르세요.');
    if (process.env.NO_BROWSER !== '1') openBrowser(baseUrl);
  });

  const shutdown = () => { removeInstanceLock(config.dataDir); server.closeAllConnections(); server.close(); store.close(); process.exit(0); };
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

main().catch((err) => { console.error('시작하지 못했습니다:', err); process.exit(1); });
