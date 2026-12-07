import { fakeTunnel } from './helpers/fakeTunnel.js';
import { test, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { openStore } from '../src/server/db.js';
import { EventHub } from '../src/server/events.js';
import { RunManager } from '../src/server/orchestrator/runManager.js';
import { createApp } from '../src/server/http/api.js';
import { AdapterError, type GenerateRequest } from '../src/server/adapters/types.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

// 모델 동작: 메시지에 '천천히'가 있으면 중단될 때까지 기다리고, 아니면 바로 답한다.
const adapter = {
  async generate(req: GenerateRequest) {
    const last = req.turns.at(-1)!.content;
    if (last.includes('천천히')) {
      req.onDelta('쓰는 중');
      await new Promise<void>((r) => req.signal.addEventListener('abort', () => r()));
      throw new AdapterError('중단됨', 'cancelled');
    }
    await new Promise((r) => setTimeout(r, 20));
    const text = `${req.modelId} 답변`;
    req.onDelta(text);
    return text;
  },
};

let server: http.Server; let base = ''; let browser: any; let store: ReturnType<typeof openStore>;
beforeAll(async () => {
  store = openStore(':memory:'); store.ensureRoom('main');
  const hub = new EventHub();
  server = http.createServer(createApp({ store, hub, runs: new RunManager(store, hub), adapters: { anthropic: adapter, openai: adapter }, publicDir: path.resolve('public'), baseUrl: () => base, tunnel: fakeTunnel(() => base) }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
});
afterAll(async () => { await browser?.close(); server.closeAllConnections(); server.close(); });

async function open() {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(8000);
  await page.goto(base);
  await page.waitForSelector('[data-testid=composer]');
  return page;
}
async function send(page: any, text: string) {
  await page.fill('[data-testid=input]', text);
  await page.click('[data-testid=send]');
}

test('send in broadcast mode shows one bubble per staff and unlocks after', async () => {
  const page = await open();
  await send(page, '안녕하세요');
  await page.waitForSelector('.bubble[data-author="GPT"] .text:text("gpt-5.6-sol 답변")');
  await page.waitForSelector('.bubble[data-author="클로드"] .text:text("claude-opus-5-5 답변")');
  await page.waitForSelector('.bubble[data-author="코덱스"] .text:text("gpt-5.5 답변")');
  await page.waitForFunction(() => !(document.querySelector('[data-testid=input]') as HTMLTextAreaElement).disabled);
  expect(await page.locator('[data-testid=send]').textContent()).toBe('보내기');
  expect(await page.locator('.team [data-name="그록"]').textContent()).toContain('키 없음');
  await page.close();
});

test('stop button cancels and shows (중단됨)', async () => {
  const page = await open();
  await send(page, '천천히 해줘');
  await page.waitForSelector('[data-testid=send]:text("중단")');
  await page.waitForSelector('.bubble[data-author="클로드"] .text:text("쓰는 중")');
  await page.click('[data-testid=send]');
  await page.waitForSelector('.bubble[data-author="클로드"] .text:text("(중단됨)")');
  await page.waitForSelector('[data-testid=send]:text("보내기")');
  await page.close();
});

test('settings: disable a staff member → it no longer answers', async () => {
  const page = await open();
  await page.click('[data-testid=open-settings]');
  await page.uncheck('.staff-row[data-name="코덱스"] input[name=enabled]');
  await page.click('.staff-row[data-name="코덱스"] [data-action=save]');
  await page.waitForFunction(() => document.querySelector('.staff-row[data-name="코덱스"]')?.getAttribute('data-saved') === '1');
  await page.click('[data-testid=close-settings]');
  const before = await page.locator('.bubble[data-author="코덱스"]').count();
  await send(page, '두 번째 질문');
  await page.waitForSelector('.bubble[data-author="GPT"] >> nth=' + before);
  await page.waitForFunction(() => !(document.querySelector('[data-testid=input]') as HTMLTextAreaElement).disabled);
  expect(await page.locator('.bubble[data-author="코덱스"]').count()).toBe(before);
  await page.close();
});

test('delegate mode is disabled with reason when lead unavailable', async () => {
  const page = await open();
  await page.click('[data-testid=open-settings]');
  await page.uncheck('.staff-row[data-name="클로드"] input[name=enabled]');
  await page.click('.staff-row[data-name="클로드"] [data-action=save]');
  await page.click('[data-testid=close-settings]');
  await page.waitForFunction(() => (document.querySelector('input[value=delegate]') as HTMLInputElement).disabled);
  expect(await page.locator('[data-testid=delegate-reason]').textContent()).toContain('팀장(클로드)을 사용할 수 없습니다');
  // 원상 복구
  await page.click('[data-testid=open-settings]');
  await page.check('.staff-row[data-name="클로드"] input[name=enabled]');
  await page.click('.staff-row[data-name="클로드"] [data-action=save]');
  await page.click('[data-testid=close-settings]');
  await page.close();
});

test('message text with <script> renders as text', async () => {
  const page = await open();
  await send(page, '<img src=x onerror="window.__xss=1"><script>window.__xss=1</script>');
  await page.waitForSelector('.bubble[data-author="나"] .text:has-text("<script>")');
  expect(await page.evaluate(() => (window as any).__xss)).toBeUndefined();
  await page.waitForFunction(() => !(document.querySelector('[data-testid=input]') as HTMLTextAreaElement).disabled);
  await page.close();
});

test('run that ends before live updates connect does not leave the composer locked', async () => {
  const post = (path: string, body?: unknown) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const { run } = await (await post('/api/rooms/main/messages', { text: '천천히 해줘', mode: 'broadcast' })).json();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(8000);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  await page.route('**/api/events*', async (route: any) => { await gate; await route.continue(); });
  await page.goto(base);
  await page.waitForSelector('[data-testid=send]:text("중단")');
  await post(`/api/rooms/main/runs/${run.id}/cancel`);
  for (let i = 0; i < 100 && store.getActiveRun('main'); i++) await new Promise((r) => setTimeout(r, 20));
  release();
  await page.waitForSelector('[data-testid=send]:text("보내기")', { timeout: 6000 });
  await page.close();
});

async function createRoom(page: any, template: '회의록' | '일정관리' | '빈 방', name: string) {
  await page.click('[data-testid=new-room-open]');
  await page.selectOption('[data-testid=new-room-template]', { label: template });
  await page.fill('[data-testid=new-room-name]', name);
  await page.click('[data-testid=new-room-create]');
  await page.waitForSelector(`#rooms .room-item.current:has-text("${name}")`);
}
const roomItem = (name: string) => `#rooms .room-item:has-text("${name}")`;

test('create a minutes room from the sidebar and it becomes the current room', async () => {
  const page = await open();
  await createRoom(page, '회의록', '주간회의');
  await page.waitForFunction(() => document.querySelector('[data-testid=room-title]')?.textContent === '주간회의');
  expect(await page.locator('[data-testid=room-purpose]').textContent()).toContain('결정사항');
  await page.waitForSelector('.team [data-name="클로드"]:not(.off)');
  expect(await page.locator('.team .member:not(.off)').count()).toBe(1);
  await page.close();
});

test("switching rooms shows only that room's messages", async () => {
  const page = await open();
  await send(page, '일반 방 질문');
  await page.waitForSelector('.bubble[data-author="클로드"] .text:text("claude-opus-5-5 답변")');
  await page.waitForFunction(() => !(document.querySelector('[data-testid=input]') as HTMLTextAreaElement).disabled);
  await page.click(roomItem('주간회의'));
  await page.waitForSelector('#rooms .room-item.current:has-text("주간회의")');
  await page.waitForFunction(() => document.querySelectorAll('.bubble').length === 0);
  await page.click(roomItem('일반'));
  await page.waitForSelector('.bubble:has-text("일반 방 질문")');
  await page.close();
});

test('a run in another room marks it running and unread in the sidebar', async () => {
  const page = await open();
  await page.click(roomItem('주간회의'));
  await page.waitForSelector('#rooms .room-item.current:has-text("주간회의")');
  const post = (path: string, body?: unknown) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const { run } = await (await post('/api/rooms/main/messages', { text: '천천히 해줘', mode: 'broadcast' })).json();
  await page.waitForSelector('#rooms .room-item.running:has-text("일반")');
  await post(`/api/rooms/main/runs/${run.id}/cancel`);
  await page.waitForSelector('#rooms .room-item.unread:has-text("일반")');
  await page.waitForSelector('#rooms .room-item:has-text("일반"):not(.running)');
  // 그 방으로 가면 안 읽음이 사라진다
  await page.click(roomItem('일반'));
  await page.waitForSelector('#rooms .room-item.current:has-text("일반"):not(.unread)');
  await page.close();
});

test('the chosen room is remembered after reload', async () => {
  const page = await open();
  await page.click(roomItem('주간회의'));
  await page.waitForSelector('#rooms .room-item.current:has-text("주간회의")');
  await page.reload();
  await page.waitForSelector('#rooms .room-item.current:has-text("주간회의")');
  await page.waitForFunction(() => document.querySelector('[data-testid=room-title]')?.textContent === '주간회의');
  await page.close();
});

test('screenshot', async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  await page.goto(base);
  await page.waitForSelector('.bubble');
  await page.screenshot({ path: 'docs/screenshot.png' });
  await page.close();
});
