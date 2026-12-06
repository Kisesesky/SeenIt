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
  const env: Record<string, string | undefined> = { ...fromFile, ...(opts.env ?? process.env) };

  const keys: Partial<Record<ProviderId, string>> = {};
  for (const [provider, name] of Object.entries(KEY_ENV) as [ProviderId, string][]) {
    const value = env[name]?.trim();
    if (value) keys[provider] = value;
  }
  const port = Number.parseInt(env.PORT ?? '', 10);
  return {
    baseDir,
    dataDir: env.AI_COMPANY_DATA_DIR?.trim() || path.join(baseDir, 'data'),
    keys,
    port: Number.isFinite(port) && port > 0 ? port : DEFAULT_PORT,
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
