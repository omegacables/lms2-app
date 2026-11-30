// AI 呼び出し（Claude / Gemini 共通）の型

export type AIPurpose = 'generation' | 'review';

/** 思考量。'default' はモデルの既定に任せる（Claude の添削は high） */
export type ThinkingEffort = 'minimal' | 'low' | 'medium' | 'high' | 'default';

export interface AIGenerateOptions {
  purpose: AIPurpose;
  /** Gemini 2.5 系でのみ使う（Gemini 3 系と Claude は無視） */
  temperature?: number;
  thinking?: ThinkingEffort;
  timeoutMs?: number;
}

export class AITimeoutError extends Error {
  constructor(model: string, ms: number) {
    super(`AI の応答がタイムアウトしました (${model}, ${ms}ms)`);
    this.name = 'AITimeoutError';
  }
}
