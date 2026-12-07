import type { TunnelControl } from '../../src/server/tunnel/tunnel.js';

/** 시험용 터널: 주소만 정해 둔다 (상태는 꺼짐/켜짐 둘 중 하나) */
export function fakeTunnel(url: () => string | null = () => null): TunnelControl {
  const status = () => ({ state: url() ? ('on' as const) : ('off' as const), url: url(), error: null, needsInstall: false });
  return { status, start: async () => status(), stop: () => {} };
}
