import { NextRequest, NextResponse, after } from 'next/server';
import { getAuthUser } from '@/lib/auth/getUser';
import { createAdminSupabaseClient } from '@/lib/database/supabase';
import { submitForReview } from '@/lib/quiz/submitForReview';
import { generateFinalAutoReview } from '@/lib/quiz/autoFinalReview';
import { computeGateState } from '@/lib/quiz/gating';
import { issueCertificateIfEligible } from '@/lib/certificate/issue';
import { notifyUsers } from '@/lib/notify';

export const runtime = 'nodejs';
// 提出後に自動添削を作るため、応答後もしばらく処理を続ける
export const maxDuration = 300;

// POST /api/quizzes/[id]/submit
// body: { access_token?, choice_set_id?, answers: [{ question_id, selected_index? , answer_text? }] }
// 提出制テスト（記述式／選択式 grading_mode='review'＝最終テスト）の提出。提出後に自動で添削して返却する
// （AI の添削ができなかった場合は添削待ちのまま残り、講師が添削画面から返却する）。
// 提出した時点で修了要件を満たせば修了証を発行する（添削の結果は待たない。2026-12-07 仕様変更）。
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const body = await request.json().catch(() => ({}));
  const { user, response } = await getAuthUser(request, body.access_token);
  if (!user) return response!;

  const { id } = await params;
  const admin = createAdminSupabaseClient();

  const outcome = await submitForReview(
    admin,
    user.id,
    Number(id),
    Array.isArray(body.answers) ? body.answers : [],
    body.choice_set_id ? String(body.choice_set_id) : null
  );
  // 提出できたら自動で添削して返却する（応答を返したあとに実行）
  if (outcome.status === 200) {
    const quizId = Number(id);

    // 最終テストに回答した時点で修了証を発行する
    let certificateIssued = false;
    try {
      const courseId = typeof outcome.body.course_id === 'number' ? outcome.body.course_id : null;
      if (courseId !== null) {
        const state = await computeGateState(admin, user.id, courseId);
        if (state.allPassed) {
          const cert = await issueCertificateIfEligible(admin, user.id, courseId);
          if (cert.ok) {
            certificateIssued = true;
            if (cert.created) {
              await notifyUsers(admin, [user.id], {
                title: '修了証が発行されました',
                message: 'コースを修了しました。修了証ページからダウンロードできます。',
                type: 'certificate',
                related_type: 'course',
                related_id: courseId,
              });
            }
          } else {
            console.error('[quizzes submit] 修了証を発行できませんでした:', cert.reason);
          }
        }
      }
    } catch (e) {
      console.error('[quizzes submit] 修了証の発行に失敗:', e);
    }
    outcome.body.certificate_issued = certificateIssued;
    after(async () => {
      await generateFinalAutoReview(admin, quizId, user.id);
    });
  }
  return NextResponse.json(outcome.body, { status: outcome.status });
}
