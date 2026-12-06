import type { ProviderId } from './types.js';

export type StaffDefault = { name: string; provider: ProviderId; modelId: string; role: string; isLead: boolean };

// Anthropic 외 모델 ID는 2026-12 기준 각 회사 문서/검색으로 확인한 값이다.
// 바뀌면 설정 화면에서 고치면 된다.
export const DEFAULT_STAFF: StaffDefault[] = [
  { name: '클로드', provider: 'anthropic', modelId: 'claude-opus-5-5', role: '팀장: 일을 나누고 결과를 모아 최종 답을 정리', isLead: true },
  { name: 'GPT', provider: 'openai', modelId: 'gpt-5.6-sol', role: '기획과 정리', isLead: false },
  { name: '코덱스', provider: 'openai', modelId: 'gpt-5.5', role: '코드 작성과 기술 검토', isLead: false },
  { name: '제미나이', provider: 'google', modelId: 'gemini-3.8-flash', role: '조사와 자료 정리', isLead: false },
  { name: '그록', provider: 'xai', modelId: 'grok-4.7', role: '아이디어 내기와 반론', isLead: false },
  { name: '딥시크', provider: 'deepseek', modelId: 'deepseek-v4-pro', role: '분석과 계산', isLead: false },
  { name: '키미', provider: 'moonshot', modelId: 'kimi-k3', role: '긴 문서 읽기와 요약', isLead: false },
];
