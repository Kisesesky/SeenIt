import type { Message, Participant } from '../../src/server/types.js';
let n = 0;
export function msg(over: Partial<Message>): Message {
  n++;
  return { id: `m${n}`, roomId: 'main', seq: n, authorId: 'u', runId: null, kind: 'chat', text: `t${n}`, done: true, createdAt: n, ...over };
}
export function person(over: Partial<Participant>): Participant {
  return { id: 'p', roomId: 'main', kind: 'model', name: 'P', provider: 'anthropic', modelId: 'm', role: '역할', enabled: true, isLead: false, sortOrder: 1, left: false, ...over };
}
