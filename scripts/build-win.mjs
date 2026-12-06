// Windows용 실행 파일(.exe)을 만든다: npm run build:win
// 확인용으로 --target linux-x64 도 지원한다 (같은 빌드 과정을 이 컴퓨터에서 실제로 실행해 보기 위해).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const targetArg = process.argv.indexOf('--target');
const target = targetArg > 0 ? process.argv[targetArg + 1] : 'win-x64';
if (!['win-x64', 'linux-x64'].includes(target)) throw new Error(`지원하지 않는 대상: ${target}`);
const isWin = target === 'win-x64';
const version = process.version;
const PUBLIC_FILES = ['index.html', 'app.js', 'styles.css'];
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', cwd: root });

fs.mkdirSync(dist, { recursive: true });

// 1. 서버 코드를 파일 하나로 묶기
await build({
  entryPoints: [path.join(root, 'src/server/index.ts')],
  outfile: path.join(dist, 'server.cjs'),
  bundle: true, platform: 'node', format: 'cjs', target: 'node22',
  logLevel: 'warning', logOverride: { 'empty-import-meta': 'silent' },
});

// 2~3. SEA 준비 파일 만들기 (화면 파일은 실행 파일 안에 넣는다)
const seaConfig = {
  main: path.join(dist, 'server.cjs'),
  output: path.join(dist, 'sea-prep.blob'),
  disableExperimentalSEAWarning: true,
  useCodeCache: false,
  useSnapshot: false,
  execArgv: ['--no-warnings'],
  assets: Object.fromEntries(PUBLIC_FILES.map((f) => [f, path.join(root, 'public', f)])),
};
fs.writeFileSync(path.join(dist, 'sea-config.json'), JSON.stringify(seaConfig, null, 2));
run(process.execPath, ['--experimental-sea-config', path.join(dist, 'sea-config.json')]);

// 4. 같은 버전의 Node 실행 파일 준비
const exeName = isWin ? 'ai-company.exe' : 'ai-company';
const exePath = path.join(dist, exeName);
if (isWin) {
  const local = process.env.NODE_WIN_EXE;
  if (local) {
    fs.copyFileSync(local, exePath);
  } else {
    const zipName = `node-${version}-win-x64`;
    const url = `https://nodejs.org/dist/${version}/${zipName}.zip`;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aic-node-'));
    console.log(`내려받는 중: ${url}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Node.js Windows 파일을 받지 못했습니다 (${res.status}). NODE_WIN_EXE 로 node.exe 경로를 지정하세요.`);
    const zip = path.join(tmp, `${zipName}.zip`);
    fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
    run('unzip', ['-q', '-o', zip, `${zipName}/node.exe`, '-d', tmp]);
    fs.copyFileSync(path.join(tmp, zipName, 'node.exe'), exePath);
  }
} else {
  fs.copyFileSync(process.execPath, exePath);
}

// 5. 준비 파일 주입
run(process.execPath, [path.join(root, 'node_modules/postject/dist/cli.js'), exePath, 'NODE_SEA_BLOB', path.join(dist, 'sea-prep.blob'),
  '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', '--overwrite']);
if (!isWin) fs.chmodSync(exePath, 0o755);

// 6. 배포 폴더 + zip
const outDir = path.join(dist, isWin ? 'ai-company-windows' : 'ai-company-linux');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir);
fs.copyFileSync(exePath, path.join(outDir, exeName));
fs.copyFileSync(path.join(root, '.env.example'), path.join(outDir, '.env.example'));
fs.writeFileSync(path.join(outDir, '사용법.txt'), [
  'AI 회사 사용법 (Windows)',
  '',
  '0. 먼저 zip 파일을 마우스 오른쪽 버튼 → "압축 풀기"로 풀어 주세요. (zip 안에서 바로 실행하면 설정과 기록이 저장되지 않습니다.)',
  '1. ai-company.exe 를 더블클릭합니다. 검은 창이 뜨고 브라우저에 채팅방이 열립니다.',
  '   (처음 실행할 때 "Windows의 PC 보호" 창이 뜨면 "추가 정보" → "실행"을 누르세요.)',
  '2. 처음 실행하면 이 폴더에 .env 파일이 생깁니다. 메모장으로 열고,',
  '   가지고 있는 AI 회사의 API 키를 = 뒤에 붙여넣고 저장합니다.',
  '3. 검은 창을 닫고 ai-company.exe 를 다시 실행하면 AI들이 연결됩니다.',
  '4. 끝내려면 검은 창을 닫습니다.',
  '',
  '대화 기록은 이 폴더의 data 폴더에 저장됩니다.',
].join('\r\n'));
const zipOut = `${outDir}.zip`;
fs.rmSync(zipOut, { force: true });
execFileSync('zip', ['-q', '-r', path.basename(zipOut), path.basename(outDir)], { stdio: 'inherit', cwd: dist });
console.log(`완료: ${zipOut}`);
