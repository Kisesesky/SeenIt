import { createRequire } from 'node:module';
import path from 'node:path';
import { openBrowser, startApp } from './app.js';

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
  // 콘솔 창을 닫으면 SIGHUP(윈도우는 SIGBREAK)이 온다. 그때도 터널 프로그램을 끝낸다.
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP', ...(process.platform === 'win32' ? (['SIGBREAK'] as NodeJS.Signals[]) : [])];
  for (const signal of signals) process.on(signal, shutdown);
}

main().catch((err) => { console.error('시작하지 못했습니다:', err); process.exit(1); });
