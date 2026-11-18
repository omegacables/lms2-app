import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser } from '@/lib/auth/getUser';
import { createAdminSupabaseClient } from '@/lib/database/supabase';
import { computeGateState } from '@/lib/quiz/gating';

export const runtime = 'nodejs';

// GET /api/courses/[id]/learning-path
// 受講者向け：動画とクイズを一列に並べた学習パスと、通過・解放状況を返す。
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { user, response } = await getAuthUser(request);
  if (!user) return response!;

  const { id } = await params;
  const courseId = Number(id);
  const admin = createAdminSupabaseClient();

  const state = await computeGateState(admin, user.id, courseId);

  // 管理者・講師・社労士は動画の順番ロックの対象外（再生URL API と同じ扱い）。一覧でもロック表示にしない
  const { data: profile } = await admin
    .from('user_profiles')
    .select('role')
    .eq('id', user.id)
    .single();
  const isStaff =
    profile?.role === 'admin' || profile?.role === 'instructor' || profile?.role === 'labor_consultant';
  const videoUnlocked = isStaff
    ? Object.fromEntries(Object.keys(state.videoUnlocked).map((k) => [k, { unlocked: true }]))
    : state.videoUnlocked;

  return NextResponse.json({
    steps: state.steps,
    videoUnlocked,
    quizUnlocked: state.quizUnlocked,
    quizPassed: state.quizPassed,
    allPassed: state.allPassed,
  });
}
