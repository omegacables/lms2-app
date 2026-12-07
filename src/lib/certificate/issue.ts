import type { SupabaseClient } from '@supabase/supabase-js';
import { computeGateState } from '@/lib/quiz/gating';

export type IssueResult =
  | { ok: true; created: boolean; certificateId: string; completionDate: string }
  | { ok: false; reason: string; progress?: { completed: number; total: number } };

function generateCertificateId(): string {
  const random = Math.random().toString(36).substring(2, 9).toUpperCase();
  return `CERT-${Date.now()}-${random}`;
}

type ViewLog = { video_id: number; completed_at: string | null; last_updated: string | null; created_at: string | null };

/**
 * 通信制コースで修了要件をすべて満たした日時。
 *  - 動画：その動画を初めて完了した日時（あとで見直した日時は使わない）
 *  - 小テスト：全設問に回答し終えた日時（設問ごとの最初の回答のうち最も遅いもの）
 *  - 最終テスト（提出制）：最初に提出した日時（＝最終テストに回答した時点）
 * のうち最も遅いもの。求められないときは null（呼び出し側の日付を使う）。
 */
export async function requirementsMetAt(
  admin: SupabaseClient,
  userId: string,
  steps: { type: 'video' | 'quiz'; id: number; quiz_type?: string; grading_mode?: string }[],
  completedLogs: ViewLog[]
): Promise<Date | null> {
  const times: number[] = [];
  const bump = (t: number) => {
    if (Number.isFinite(t)) times.push(t);
  };

  // 動画：初めて完了した日時
  const firstDone = new Map<number, number>();
  for (const l of completedLogs) {
    const t = new Date(l.completed_at || l.last_updated || l.created_at || '').getTime();
    if (!Number.isFinite(t)) continue;
    const cur = firstDone.get(l.video_id);
    if (cur === undefined || t < cur) firstDone.set(l.video_id, t);
  }
  for (const s of steps) {
    if (s.type === 'video' && firstDone.has(s.id)) bump(firstDone.get(s.id)!);
  }

  // テスト：回答した日時
  const quizSteps = steps.filter((s) => s.type === 'quiz');
  if (quizSteps.length > 0) {
    const { data: attempts } = await admin
      .from('quiz_attempts')
      .select('quiz_id, question_id, answered_at')
      .eq('user_id', userId)
      .in('quiz_id', quizSteps.map((s) => s.id));
    for (const q of quizSteps) {
      const rows = (attempts || []).filter((a) => a.quiz_id === q.id && a.answered_at);
      if (rows.length === 0) continue;
      if (q.quiz_type === 'essay' || q.grading_mode === 'review') {
        bump(Math.min(...rows.map((a) => new Date(a.answered_at).getTime())));
      } else {
        const firstByQuestion = new Map<number, number>();
        for (const a of rows) {
          const t = new Date(a.answered_at).getTime();
          const cur = firstByQuestion.get(a.question_id);
          if (cur === undefined || t < cur) firstByQuestion.set(a.question_id, t);
        }
        bump(Math.max(...Array.from(firstByQuestion.values())));
      }
    }
  }
  return times.length === 0 ? null : new Date(Math.max(...times));
}

/**
 * 修了要件を満たしていれば修了証を発行する（冪等）。
 * 通常コース: 全動画（active かつ file_url あり）が完了していること。
 * 通信制コース（test_required=true）: 加えて全小テストに回答＋最終テストを提出（=gate.allPassed）。
 *   最終テストの添削結果は待たない（2026-12-07 仕様変更）。修了日は要件をすべて満たした時点
 *   （各動画を初めて完了した日時・各テストに回答した日時のうち最も遅いもの）。
 */
export async function issueCertificateIfEligible(
  admin: SupabaseClient,
  userId: string,
  courseId: number
): Promise<IssueResult> {
  // 既存証明書
  const { data: existing } = await admin
    .from('certificates')
    .select('id, completion_date')
    .eq('user_id', userId)
    .eq('course_id', courseId)
    .maybeSingle();
  if (existing) {
    return { ok: true, created: false, certificateId: existing.id, completionDate: existing.completion_date };
  }

  const { data: course } = await admin
    .from('courses')
    .select('id, title, test_required')
    .eq('id', courseId)
    .single();
  if (!course) return { ok: false, reason: 'コースが見つかりません' };

  const { data: userProfile } = await admin
    .from('user_profiles')
    .select('display_name, email')
    .eq('id', userId)
    .single();
  if (!userProfile) return { ok: false, reason: 'ユーザーが見つかりません' };

  // 動画完了チェック
  const { data: videos } = await admin
    .from('videos')
    .select('id, file_url')
    .eq('course_id', courseId)
    .eq('status', 'active')
    .not('file_url', 'is', null);
  const totalVideos = (videos || []).filter((v) => v.file_url).length;

  const { data: completedLogs } = await admin
    .from('video_view_logs')
    .select('video_id, completed_at, last_updated, created_at')
    .eq('user_id', userId)
    .eq('course_id', courseId)
    .eq('status', 'completed');
  const completedIds = new Set((completedLogs || []).map((l) => l.video_id));
  const completedVideos = completedIds.size;

  if (completedVideos < totalVideos) {
    return { ok: false, reason: `コースが完了していません (${completedVideos}/${totalVideos} 動画完了)`, progress: { completed: completedVideos, total: totalVideos } };
  }

  // 完了日 = 最後に完了した動画の日時
  let completionDate = new Date();
  if (completedLogs && completedLogs.length > 0) {
    const last = completedLogs.reduce((latest, log) => {
      const d = new Date(log.completed_at || log.last_updated || log.created_at);
      const ld = new Date(latest.completed_at || latest.last_updated || latest.created_at);
      return d > ld ? log : latest;
    }, completedLogs[0]);
    completionDate = new Date(last.completed_at || last.last_updated || last.created_at);
  }

  // 通信制コースはテストへの回答も必須
  if (course.test_required) {
    const gate = await computeGateState(admin, userId, courseId);
    if (!gate.allPassed) {
      return { ok: false, reason: '小テスト・最終テストが未完了です（全テストへの回答が必要）' };
    }
    const metAt = await requirementsMetAt(admin, userId, gate.steps, completedLogs || []);
    if (metAt) completionDate = metAt;
  }

  // completion_date は date 型。toISOString() のまま入れると UTC の日付になり、
  // 日本時間 0〜9時の修了が前日になるので、日本時間の日付（YYYY-MM-DD）で保存する
  const completionDateJst = completionDate.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' });

  const certificateId = generateCertificateId();
  const { data: created, error } = await admin
    .from('certificates')
    .insert({
      id: certificateId,
      user_id: userId,
      course_id: courseId,
      user_name: userProfile.display_name || userProfile.email || 'ユーザー',
      course_title: course.title,
      completion_date: completionDateJst,
      is_active: true,
      created_at: new Date().toISOString(),
    })
    .select('id')
    .single();

  if (error) {
    // 競合で既に作られた場合は取得し直す
    if (error.code === '23505' || error.message?.includes('duplicate')) {
      const { data: race } = await admin
        .from('certificates')
        .select('id, completion_date')
        .eq('user_id', userId)
        .eq('course_id', courseId)
        .maybeSingle();
      if (race) return { ok: true, created: false, certificateId: race.id, completionDate: race.completion_date };
    }
    return { ok: false, reason: `証明書の作成に失敗しました: ${error.message}` };
  }

  return { ok: true, created: true, certificateId: created.id, completionDate: completionDateJst };
}
