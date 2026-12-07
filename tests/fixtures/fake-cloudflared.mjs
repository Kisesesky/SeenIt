// 시험용 가짜 cloudflared. FAKE_MODE: url | silent | die-after-url
const mode = process.env.FAKE_MODE ?? 'url';
const url = 'https://abc-def.trycloudflare.com';
if (mode === 'silent') {
  setInterval(() => {}, 1000);
} else {
  console.log('2026-01-01T00:00:00Z INF Thank you for trying Cloudflare Tunnel');
  console.error('2026-01-01T00:00:00Z INF Requesting new quick Tunnel on trycloudflare.com...');
  console.error(`2026-01-01T00:00:00Z INF |  ${url}  |`);
  if (mode === 'die-after-url') setTimeout(() => process.exit(1), 100);
  else setInterval(() => {}, 1000);
}
