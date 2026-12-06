// 실제 API 키로 각 공급자 기본 모델에 짧게 한 번씩 물어본다: npm run smoke
import { loadConfig } from '../src/server/config.js';
import { createAdapters, PROVIDERS } from '../src/server/adapters/registry.js';
import { DEFAULT_STAFF } from '../src/server/defaults.js';
import type { ProviderId } from '../src/server/types.js';

const config = loadConfig();
const adapters = createAdapters(config.keys, { timeoutMs: 60_000 });

for (const staff of DEFAULT_STAFF) {
  const adapter = adapters[staff.provider as ProviderId];
  if (!adapter) {
    console.log(`키 없음: ${staff.name} (${PROVIDERS[staff.provider].envKey})`);
    continue;
  }
  try {
    const text = await adapter.generate({
      modelId: staff.modelId, system: '짧게 답하세요.', turns: [{ role: 'user', content: '한 단어로 인사해 줘' }],
      signal: AbortSignal.timeout(60_000), onDelta: () => {},
    });
    console.log(`성공: ${staff.name} (${staff.modelId}) → ${text.trim().slice(0, 40)}`);
  } catch (err) {
    console.log(`실패: ${staff.name} (${staff.modelId}) → ${(err as Error).message}`);
  }
}
