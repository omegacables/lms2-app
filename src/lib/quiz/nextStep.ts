// 受講者画面用：学習パス（動画と小テストを一列に並べたもの）から、いまのステップの次に進む先を決める。
// 並びと通過・解放の判定は、サーバー（GET /api/courses/[id]/learning-path）が返すものをそのまま使う。

import { supabase } from '@/lib/database/supabase';
import type { GateStep } from '@/lib/quiz/gating';

export async function fetchLearningPathSteps(courseId: number): Promise<GateStep[] | null> {
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`/api/courses/${courseId}/learning-path`, {
      headers: { Authorization: session?.access_token ? `Bearer ${session.access_token}` : '' },
    });
    if (!res.ok) return null;
    const json = await res.json();
    return Array.isArray(json.steps) ? json.steps : null;
  } catch {
    return null;
  }
}

/**
 * current の次に進むステップを返す。
 *   - 次の動画までの間に、まだ通過していないテストがあればそのテスト
 *   - 無ければ次の動画
 *   - 並びの最後まで来ていれば null
 *   - current が並びに無ければ undefined（呼び出し側で従来の動きにする）
 * 返したテストが受けられるか（unlocked）は呼び出し側で確かめる。
 */
export function findNextStep(
  steps: GateStep[],
  current: { type: GateStep['type']; id: number }
): GateStep | null | undefined {
  const idx = steps.findIndex((s) => s.type === current.type && s.id === current.id);
  if (idx === -1) return undefined;
  for (const s of steps.slice(idx + 1)) {
    if (s.type === 'video') return s;
    if (!s.passed) return s;
  }
  return null;
}

/** ステップの画面のURL（記述式の最終テストは課題ページで受ける。動画は自動再生で開く） */
export function stepHref(courseId: number, step: Pick<GateStep, 'type' | 'id' | 'quiz_type'>): string {
  if (step.type === 'video') return `/courses/${courseId}/videos/${step.id}?autoplay=1`;
  return step.quiz_type === 'essay' ? '/homework' : `/courses/${courseId}/quiz/${step.id}`;
}

/** 提出して添削を受けるテスト（最終テスト）か */
export function isFinalTest(step: Pick<GateStep, 'quiz_type' | 'grading_mode'>): boolean {
  return step.quiz_type === 'essay' || step.grading_mode === 'review';
}
