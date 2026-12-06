export type ChatTurn = { role: 'user' | 'assistant'; content: string };
export type GenerateRequest = {
  modelId: string;
  system: string;
  turns: ChatTurn[];
  signal: AbortSignal;
  onDelta: (text: string) => void;
};
export interface ModelAdapter {
  generate(req: GenerateRequest): Promise<string>;
}
export type AdapterErrorKind = 'auth' | 'rate_limit' | 'refusal' | 'timeout' | 'cancelled' | 'other';
export class AdapterError extends Error {
  constructor(message: string, readonly kind: AdapterErrorKind) {
    super(message);
    this.name = 'AdapterError';
  }
}
export type AdapterOptions = { fetch?: typeof globalThis.fetch };
