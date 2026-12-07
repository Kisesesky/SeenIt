import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const CLOUDFLARED_VERSION = '2026.12.0';

export type PlatformKey = 'darwin-arm64' | 'darwin-x64' | 'win32-x64' | 'linux-x64';

export const CLOUDFLARED_ASSETS: Record<PlatformKey, { file: string; sha256: string }> = {
  'darwin-arm64': { file: 'cloudflared-darwin-arm64.tgz', sha256: '95b34a85e06aa1d11e3b62fc305fa41078f33db0774f9c6ef5a298f52b1ba9dc' },
  'darwin-x64': { file: 'cloudflared-darwin-amd64.tgz', sha256: '0a36e20797f48bf8db09baa95a99a5f1293ebdc027b46ad9bc82b3166e0d791b' },
  'win32-x64': { file: 'cloudflared-windows-amd64.exe', sha256: 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba' },
  'linux-x64': { file: 'cloudflared-linux-amd64', sha256: '55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef' },
};

const DOWNLOAD_TIMEOUT_MS = 120_000;

const exeName = (platform: string) => (platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');

const isRunnableFile = (p: string) => {
  try { return fs.statSync(p).isFile(); } catch { return false; }
};

/** 내려받아 둔 파일을 먼저, 없으면 PATH 에서 cloudflared 를 찾는다 */
export function findCloudflared(dataDir: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const name = exeName(process.platform);
  const local = path.join(dataDir, 'tools', name);
  if (isRunnableFile(local)) return local;
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const dir of (env.PATH ?? env.Path ?? '').split(sep)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (isRunnableFile(candidate)) return candidate;
  }
  return null;
}

const platformKeyOf = (): string => `${process.platform}-${process.arch}`;

/** 공식 릴리스에서 받고, SHA-256 이 맞을 때만 제자리에 놓는다 */
export async function installCloudflared(dataDir: string, opts: { fetch?: typeof fetch; platformKey?: string; assets?: Record<string, { file: string; sha256: string }> } = {}): Promise<string> {
  const key = opts.platformKey ?? platformKeyOf();
  const table: Record<string, { file: string; sha256: string }> = opts.assets ?? CLOUDFLARED_ASSETS;
  const asset = table[key];
  if (!asset) throw new Error('이 컴퓨터에서는 자동 설치를 지원하지 않습니다. cloudflared 를 직접 설치하세요.');
  const doFetch = opts.fetch ?? fetch;
  const toolsDir = path.join(dataDir, 'tools');
  fs.mkdirSync(toolsDir, { recursive: true });
  const target = path.join(toolsDir, exeName(key.startsWith('win32') ? 'win32' : 'other'));
  const tmp = path.join(toolsDir, `download-${crypto.randomUUID()}`);

  try {
    let bytes: Buffer;
    try {
      const res = await doFetch(`https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/${asset.file}`, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`응답 ${res.status}`);
      bytes = Buffer.from(await res.arrayBuffer());
    } catch (err) {
      throw new Error(`Cloudflare 연결 프로그램을 받지 못했습니다: ${(err as Error).message}`);
    }
    if (crypto.createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw new Error('받은 파일이 올바르지 않습니다');
    fs.writeFileSync(tmp, bytes);
    if (asset.file.endsWith('.tgz')) {
      // 맥: 압축을 푼 뒤 실행 파일만 옮긴다
      const extractDir = `${tmp}-extract`;
      fs.mkdirSync(extractDir, { recursive: true });
      try {
        execFileSync('tar', ['-xzf', tmp, '-C', extractDir]);
        fs.renameSync(path.join(extractDir, 'cloudflared'), target);
      } finally {
        fs.rmSync(extractDir, { recursive: true, force: true });
      }
    } else {
      fs.renameSync(tmp, target);
    }
    fs.chmodSync(target, 0o755);
    return target;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
