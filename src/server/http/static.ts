import fs from 'node:fs';
import path from 'node:path';
import type http from 'node:http';
import { createRequire } from 'node:module';
import { isSea } from '../config.js';

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
export const PUBLIC_FILES = ['index.html', 'rooms.js', 'app.js', 'styles.css'];

function readAsset(name: string, publicDir: string | null): Buffer | null {
  if (!PUBLIC_FILES.includes(name)) return null;
  if (isSea()) {
    const require = createRequire(import.meta.url ?? __filename);
    return Buffer.from(require('node:sea').getAsset(name) as ArrayBuffer);
  }
  if (!publicDir) return null;
  const file = path.join(publicDir, name);
  return fs.existsSync(file) ? fs.readFileSync(file) : null;
}

/** 정적 파일을 처리했으면 true */
export function serveStatic(publicDir: string | null) {
  return (raw: http.IncomingMessage, res: http.ServerResponse): boolean => {
    if (raw.method !== 'GET') return false;
    const pathname = new URL(raw.url ?? '/', 'http://localhost').pathname;
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    const body = readAsset(name, publicDir);
    if (!body) return false;
    res.writeHead(200, { 'content-type': TYPES[path.extname(name)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
    return true;
  };
}
