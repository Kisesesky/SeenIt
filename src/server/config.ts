import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import dotenv from 'dotenv';
import type { ProviderId } from './types.js';

export type AppConfig = {
  baseDir: string;
  dataDir: string;
  keys: Partial<Record<ProviderId, string>>;
  port: number;
};

export const KEY_ENV: Record<ProviderId, string> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GEMINI_API_KEY',
  xai: 'XAI_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  moonshot: 'MOONSHOT_API_KEY',
};

export const DEFAULT_PORT = 4317;

export function isSea(): boolean {
  try {
    const require = createRequire(import.meta.url ?? __filename);
    return require('node:sea').isSea();
  } catch {
    return false;
  }
}

function defaultBaseDir(): string {
  return isSea() ? path.dirname(process.execPath) : process.cwd();
}

export function loadConfig(opts: { baseDir?: string; env?: NodeJS.ProcessEnv } = {}): AppConfig {
  const baseDir = opts.baseDir ?? defaultBaseDir();
  const envFile = path.join(baseDir, '.env');
  const fromFile = fs.existsSync(envFile) ? dotenv.parse(fs.readFileSync(envFile)) : {};
  const shell = opts.env ?? process.env;
  // 셸 환경변수가 우선하지만, 비어 있는 값은 .env 값을 덮지 않는다.
  const env: Record<string, string | undefined> = { ...fromFile };
  for (const [k, v] of Object.entries(shell)) if (v !== undefined && v.trim() !== '') env[k] = v;

  const keys: Partial<Record<ProviderId, string>> = {};
  for (const [provider, name] of Object.entries(KEY_ENV) as [ProviderId, string][]) {
    const value = env[name]?.trim();
    if (value) keys[provider] = value;
  }
  const port = Number.parseInt(env.PORT ?? '', 10);
  return {
    baseDir,
    dataDir: env.SEENIT_DATA_DIR?.trim() || path.join(baseDir, 'data'),
    keys,
    port: Number.isFinite(port) && port > 0 && port <= 65535 ? port : DEFAULT_PORT,
  };
}

function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

export async function findFreePort(start: number, attempts = 11): Promise<number> {
  for (let port = start; port < start + attempts; port++) {
    if (await canListen(port)) return port;
  }
  throw new Error('사용할 수 있는 포트가 없습니다');
}

export const ENV_TEMPLATE = `# 각 AI 회사에서 받은 API 키를 = 뒤에 붙여넣으세요. 없는 칸은 비워 두면 그 AI는 꺼집니다.
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
GEMINI_API_KEY=
XAI_API_KEY=
DEEPSEEK_API_KEY=
MOONSHOT_API_KEY=
`;

/** .env 가 없으면 빈 양식으로 만든다. 새로 만들었으면 true. */
export function ensureEnvFile(baseDir: string): boolean {
  const file = path.join(baseDir, '.env');
  if (fs.existsSync(file)) return false;
  fs.writeFileSync(file, ENV_TEMPLATE);
  return true;
}

// ---- 한 번에 하나만 실행 (같은 data 폴더를 두 프로그램이 함께 쓰면 기록이 망가진다) ----
export type InstanceInfo = { pid: number; port: number };
const lockFile = (dataDir: string) => path.join(dataDir, 'instance.json');

export function readInstanceLock(dataDir: string): InstanceInfo | null {
  try {
    const data = JSON.parse(fs.readFileSync(lockFile(dataDir), 'utf8'));
    return Number.isInteger(data.pid) && Number.isInteger(data.port) ? { pid: data.pid, port: data.port } : null;
  } catch {
    return null;
  }
}

export function writeInstanceLock(dataDir: string, port: number): void {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(lockFile(dataDir), JSON.stringify({ pid: process.pid, port }));
}

export function removeInstanceLock(dataDir: string): void {
  const current = readInstanceLock(dataDir);
  if (current?.pid === process.pid) fs.rmSync(lockFile(dataDir), { force: true });
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** 이미 실행 중인 SeenIt이 있으면 그 주소를 돌려준다. */
export async function findRunningInstance(dataDir: string): Promise<string | null> {
  const lock = readInstanceLock(dataDir);
  if (!lock || lock.pid === process.pid || !isProcessAlive(lock.pid)) return null;
  const url = `http://127.0.0.1:${lock.port}`;
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) });
    const body = (await res.json()) as { app?: string };
    return body.app === 'seenit' ? url : null;
  } catch {
    return null;
  }
}
