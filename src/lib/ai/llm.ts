// AI 呼び出しの入口（サーバー専用）。Claude と Gemini を環境変数で切り替える。
//
//   AI_PROVIDER=claude  … Claude を使う（ANTHROPIC_API_KEY が必要）
//   AI_PROVIDER=gemini  … Gemini を使う（GEMINI_API_KEY が必要）
//   未設定              … ANTHROPIC_API_KEY があれば Claude、なければ GEMINI_API_KEY があれば Gemini
//
// 添削（小テストの自動添削・最終テストの自動添削・講師の AI 下書き・赤ペン）と
// 回答文生成（generated 方式の選択肢）の両方がここを通る。

import { claudeGenerateJSON, claudeModelName, isClaudeConfigured } from './claude';
import { geminiGenerateJSON, geminiModelName, isGeminiConfigured } from './gemini';
import type { AIGenerateOptions, AIPurpose } from './types';

export { AITimeoutError } from './types';
export type { AIGenerateOptions, AIPurpose, ThinkingEffort } from './types';

export type AIProvider = 'claude' | 'gemini';

export function aiProvider(): AIProvider | null {
  const forced = (process.env.AI_PROVIDER || '').trim().toLowerCase();
  if (forced === 'claude' || forced === 'anthropic') return isClaudeConfigured() ? 'claude' : null;
  if (forced === 'gemini') return isGeminiConfigured() ? 'gemini' : null;
  if (isClaudeConfigured()) return 'claude';
  if (isGeminiConfigured()) return 'gemini';
  return null;
}

export function isAIConfigured(): boolean {
  return aiProvider() !== null;
}

/** 未設定時のエラーメッセージ（画面・ログ用） */
export const AI_NOT_CONFIGURED_MESSAGE = 'AI が未設定です（環境変数 ANTHROPIC_API_KEY または GEMINI_API_KEY）';

/** 記録用のモデル名（quiz_auto_reviews.model・quiz_choice_sets.generator などに保存する） */
export function aiModelName(purpose: AIPurpose): string {
  return aiProvider() === 'gemini' ? geminiModelName(purpose) : claudeModelName(purpose);
}

/** JSON 応答を返すプロンプトを実行し、パース済みオブジェクトを返す */
export async function aiGenerateJSON(prompt: string, opts: AIGenerateOptions): Promise<any> {
  const provider = aiProvider();
  if (provider === 'claude') return claudeGenerateJSON(prompt, opts);
  if (provider === 'gemini') return geminiGenerateJSON(prompt, opts);
  throw new Error(AI_NOT_CONFIGURED_MESSAGE);
}
