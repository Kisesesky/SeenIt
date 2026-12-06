import { test, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Mac 실행 파일: .env 가 없으면 만들고 텍스트 편집기로 열어 준다 (Finder 에서 .env 는 보이지 않으므로).
test('start.command creates .env and opens it in TextEdit only the first time', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-sc-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin); fs.mkdirSync(path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'node_modules', '.package-lock.json'), '{}');
  fs.copyFileSync('start.command', path.join(dir, 'start.command'));
  fs.copyFileSync('.env.example', path.join(dir, '.env.example'));
  const log = path.join(dir, 'calls.log');
  for (const name of ['open', 'npm']) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/bash\necho "${name} $*" >> "${log}"\n`, { mode: 0o755 });
  }
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  execFileSync('bash', [path.join(dir, 'start.command')], { env, input: '\n' });
  expect(fs.readFileSync(path.join(dir, '.env'), 'utf8')).toContain('ANTHROPIC_API_KEY=');
  expect(fs.readFileSync(log, 'utf8').split('\n')).toEqual(['open -e .env', 'npm start', '']);
  fs.writeFileSync(log, '');
  execFileSync('bash', [path.join(dir, 'start.command')], { env, input: '\n' });
  expect(fs.readFileSync(log, 'utf8')).toBe('npm start\n');
});

test('start.command reinstalls when a previous install was interrupted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-sc2-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin); fs.mkdirSync(path.join(dir, 'node_modules'));  // 반쯤 설치됨: .package-lock.json 없음
  fs.copyFileSync('start.command', path.join(dir, 'start.command'));
  fs.writeFileSync(path.join(dir, '.env'), 'X=1');
  const log = path.join(dir, 'calls.log');
  for (const name of ['open', 'npm']) fs.writeFileSync(path.join(bin, name), `#!/bin/bash\necho "${name} $*" >> "${log}"\n`, { mode: 0o755 });
  execFileSync('bash', [path.join(dir, 'start.command')], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  expect(fs.readFileSync(log, 'utf8')).toBe('npm install --no-audit --no-fund\nnpm start\n');
});
