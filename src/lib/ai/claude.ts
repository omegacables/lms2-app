// Anthropic Claude 呼び出しの共通ヘルパー（サーバー専用）。
// 環境変数 ANTHROPIC_API_KEY が必要。呼び出し側は lib/ai/llm.ts の aiGenerateJSON を使う（Gemini と切り替えられる）。
//
// モデルは用途ごとに切り替えられる（上から優先）:
//   回答文生成 … CLAUDE_MODEL_GENERATION → CLAUDE_MODEL → claude-opus-5-5
//   添削       … CLAUDE_MODEL_REVIEW     → CLAUDE_MODEL → claude-opus-5-5
// Claude Opus 5.5 は思考を止められず、temperature も受け付けない。思考の深さは effort（low〜max）で決める。
// 安全上の理由で断られた（refusal）ときは、サーバー側の予備モデル（fallbacks: 'default'）で自動的にやり直す。

import Anthropic from '@anthropic-ai/sdk';
import { AITimeoutError, type AIGenerateOptions, type AIPurpose, type ThinkingEffort } from './types';

const DEFAULT_MODEL = 'claude-opus-5-5';

/** 応答待ちの上限（ms）。回答文生成は受講者を待たせるので短め */
const DEFAULT_TIMEOUT_MS: Record<AIPurpose, number> = {
  generation: 15_000,
  review: 120_000,
};

/** 出力の上限。添削は設問ごとの赤ペン（区切りの JSON）が長くなるので多めにとる */
const MAX_TOKENS: Record<AIPurpose, number> = {
  generation: 4_000,
  review: 16_000,
};

const SYSTEM_PROMPT =
  '指示された形式の JSON オブジェクトだけを出力してください。前置き・説明・コードフェンス（```）は付けないでください。';

export function isClaudeConfigured(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

export function claudeModelName(purpose: AIPurpose): string {
  const specific = purpose === 'generation' ? process.env.CLAUDE_MODEL_GENERATION : process.env.CLAUDE_MODEL_REVIEW;
  return specific || process.env.CLAUDE_MODEL || DEFAULT_MODEL;
}

/** 呼び出し側の思考量の指定を Claude の effort に読み替える（'default' は指定しない＝モデルの既定） */
function effortFor(thinking: ThinkingEffort | undefined, purpose: AIPurpose): 'low' | 'medium' | 'high' | undefined {
  switch (thinking) {
    case 'minimal':
    case 'low':
      return 'low';
    case 'medium':
      return 'medium';
    case 'high':
      return 'high';
    default:
      // 添削は精度重視（Opus 5.5 の既定は medium なので明示する）。回答文生成は速さ重視
      return purpose === 'review' ? 'high' : 'low';
  }
}

let client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!client) client = new Anthropic();
  return client;
}

/** 応答の本文から JSON を取り出す（まれにコードフェンスや前置きが付く場合の保険つき） */
export function parseJSONText(text: string): any {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const unfenced = trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();
    try {
      return JSON.parse(unfenced);
    } catch {
      const start = unfenced.indexOf('{');
      const end = unfenced.lastIndexOf('}');
      if (start >= 0 && end > start) return JSON.parse(unfenced.slice(start, end + 1));
      throw new Error(`Claude の応答が JSON ではありません: ${trimmed.slice(0, 200)}`);
    }
  }
}

/**
 * JSON 応答を返すプロンプトを実行し、パース済みオブジェクトを返す。
 * temperature は Claude Opus 5.5 では使えないので無視する。
 */
export async function claudeGenerateJSON(prompt: string, opts: AIGenerateOptions): Promise<any> {
  if (!isClaudeConfigured()) throw new Error('ANTHROPIC_API_KEY が設定されていません');
  const model = claudeModelName(opts.purpose);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS[opts.purpose];
  const effort = effortFor(opts.thinking, opts.purpose);

  let response: Anthropic.Beta.BetaMessage;
  try {
    response = await getClient().beta.messages.create(
      {
        model,
        max_tokens: MAX_TOKENS[opts.purpose],
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: prompt }],
        ...(effort ? { output_config: { effort } } : {}),
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      },
      {
        timeout: timeoutMs,
        // 回答文生成は受講者を待たせないよう SDK の自動リトライをしない（呼び出し側が判断する）
        maxRetries: opts.purpose === 'generation' ? 0 : 1,
      }
    );
  } catch (e) {
    if (e instanceof Anthropic.APIConnectionTimeoutError) throw new AITimeoutError(model, timeoutMs);
    if (e instanceof Anthropic.APIError) {
      throw new Error(`Claude API エラー (${model}, ${e.status ?? '-'}): ${String(e.message).slice(0, 300)}`);
    }
    throw e;
  }

  if (response.stop_reason === 'refusal') {
    throw new Error(`Claude が応答を断りました (${model}, ${response.stop_details?.category ?? '理由不明'})`);
  }
  if (response.stop_reason === 'max_tokens') {
    throw new Error(`Claude の応答が長すぎて途中で切れました (${model})`);
  }

  const text = response.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('');
  if (!text) throw new Error(`Claude から応答が得られませんでした (${model})`);
  return parseJSONText(text);
}
