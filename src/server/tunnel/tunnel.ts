import type child_process from 'node:child_process';
import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { installCloudflared } from './cloudflared.js';
import type { TunnelStatus } from '../types.js';

export type { TunnelStatus };

const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;
const DEFAULT_URL_TIMEOUT_MS = 30_000;
const TIMEOUT_ERROR = '외부 주소를 받지 못했습니다 (30초)';
const STABLE_MS = 60_000;
const EXITED_ERROR = '외부 연결 프로그램이 예기치 않게 끝났습니다';

export type TunnelManagerOptions = {
  command: () => string | null;
  targetPort: number;
  onChange: (s: TunnelStatus) => void;
  spawn?: typeof child_process.spawn;
  urlTimeoutMs?: number;
};

/** cloudflared 빠른 터널 프로세스를 켜고 끈다. 저절로 끊기면 한 번만 다시 시도한다. */
export class TunnelManager {
  private current: TunnelStatus = { state: 'off', url: null, error: null, needsInstall: false };
  private child: ChildProcess | null = null;
  private timer: NodeJS.Timeout | null = null;
  private generation = 0;
  private retried = false;
  private stableTimer: NodeJS.Timeout | null = null;
  private settle: ((s: TunnelStatus) => void) | null = null;

  constructor(private opts: TunnelManagerOptions) {}

  status(): TunnelStatus { return { ...this.current }; }

  start(): Promise<TunnelStatus> {
    if (this.current.state === 'on') return Promise.resolve(this.status());
    if (this.child) return this.pending();
    const command = this.opts.command();
    if (!command) {
      this.set({ state: 'off', url: null, error: null, needsInstall: true });
      return Promise.resolve(this.status());
    }
    this.retried = false;
    const done = this.pending();
    this.launch(command);
    return done;
  }

  stop(): void {
    this.generation++;
    this.clearTimer();
    this.killChild();
    const wasOff = this.current.state === 'off' && !this.current.needsInstall;
    this.current = { state: 'off', url: null, error: null, needsInstall: false };
    if (!wasOff) this.opts.onChange(this.status());
    this.resolvePending();
  }

  private pending(): Promise<TunnelStatus> {
    const previous = this.settle;
    return new Promise((resolve) => {
      this.settle = (s) => { previous?.(s); resolve(s); };
    });
  }

  private resolvePending(): void {
    const settle = this.settle;
    this.settle = null;
    settle?.(this.status());
  }

  private set(next: TunnelStatus): void {
    this.current = next;
    this.opts.onChange(this.status());
  }

  private launch(command: string): void {
    const gen = ++this.generation;
    this.set({ state: 'starting', url: null, error: null, needsInstall: false });
    const spawn = this.opts.spawn ?? nodeSpawn;
    let child: ChildProcess;
    try {
      child = spawn(command, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${this.opts.targetPort}`], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      this.fail(gen, `외부 연결 프로그램을 켜지 못했습니다: ${(err as Error).message}`);
      return;
    }
    this.child = child;
    let found = false;
    // 주소는 줄 경계에 걸쳐 올 수 있어 끝부분만 이어 붙여 본다
    let tail = '';
    const onData = (chunk: Buffer) => {
      if (found || gen !== this.generation) return;
      const text = tail + chunk.toString();
      tail = text.slice(-200);
      const match = URL_PATTERN.exec(text);
      if (!match) return;
      found = true;
      this.clearTimer();
      this.set({ state: 'on', url: match[0], error: null, needsInstall: false });
      // 다시 시도해서 켜진 뒤 한참 안 끊기면, 나중에 끊겨도 다시 한 번 시도할 수 있게 한다
      if (this.retried) this.stableTimer = setTimeout(() => { if (gen === this.generation) this.retried = false; }, STABLE_MS).unref();
      this.resolvePending();
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (err) => { if (gen === this.generation) this.fail(gen, `외부 연결 프로그램을 켜지 못했습니다: ${err.message}`); });
    child.on('exit', () => {
      if (gen !== this.generation) return;
      this.child = null;
      this.clearTimer();
      if (found && !this.retried) {
        this.retried = true;
        this.launch(command);
      } else {
        this.fail(gen, EXITED_ERROR);
      }
    });
    this.timer = setTimeout(() => {
      if (gen === this.generation && !found) this.fail(gen, TIMEOUT_ERROR);
    }, this.opts.urlTimeoutMs ?? DEFAULT_URL_TIMEOUT_MS);
  }

  private fail(gen: number, error: string): void {
    if (gen !== this.generation) return;
    this.generation++;
    this.clearTimer();
    this.killChild();
    this.set({ state: 'error', url: null, error, needsInstall: false });
    this.resolvePending();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.stableTimer = null;
  }

  private killChild(): void {
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null) child.kill();
  }
}

export type TunnelControl = {
  status(): TunnelStatus;
  start(opts: { install?: boolean }): Promise<TunnelStatus>;
  stop(): void;
};

export function createTunnelControl(dataDir: string, manager: TunnelManager, install: typeof installCloudflared = installCloudflared): TunnelControl {
  // stop() 이 불릴 때마다 올린다. 설치하는 동안 stop() 이 불렸으면 설치 뒤에 시작하지 않는다.
  let stopEpoch = 0;
  return {
    status: () => manager.status(),
    async start({ install: allowInstall } = {}) {
      const epoch = stopEpoch;
      const first = await manager.start();
      if (!first.needsInstall || !allowInstall) return first;
      await install(dataDir);
      if (epoch !== stopEpoch) return manager.status();
      return manager.start();
    },
    stop() {
      stopEpoch++;
      manager.stop();
    },
  };
}
