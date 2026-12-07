export type ProviderId = 'anthropic' | 'openai' | 'google' | 'xai' | 'deepseek' | 'moonshot';
export type ParticipantKind = 'user' | 'model' | 'external';
export type Participant = {
  id: string;
  roomId: string;
  kind: ParticipantKind;
  name: string;
  provider: ProviderId | null;
  modelId: string | null;
  role: string;
  enabled: boolean;
  isLead: boolean;
  sortOrder: number;
  left: boolean; // 내보낸 외부 비서
};
export type MessageKind = 'chat' | 'assignment' | 'final' | 'error' | 'system';
export type Message = {
  id: string;
  roomId: string;
  seq: number;
  authorId: string;
  runId: string | null;
  kind: MessageKind;
  text: string;
  done: boolean;
  createdAt: number;
};
export type RunMode = 'broadcast' | 'delegate';
export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled';
export type Run = { id: string; roomId: string; mode: RunMode; status: RunStatus; startedAt: number; endedAt: number | null };
export type WorkState = 'waiting' | 'working' | 'done' | 'failed' | 'cancelled';
export type Room = { id: string; name: string; instructions: string; autoReply: boolean; lastMode: RunMode; inviteToken: string; createdAt: number; sortOrder: number };

/** 외부 주소(터널) 상태 — 연결 방식은 터널 모듈이 정한다 */
export type TunnelStatus = { state: 'off' | 'starting' | 'on' | 'error'; url: string | null; error: string | null; needsInstall: boolean };
