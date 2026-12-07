'use client';

import { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { MainLayout } from '@/components/layout/MainLayout';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { supabase } from '@/lib/database/supabase';
import { RedPenView } from '@/components/quiz/RedPenView';
import { AutoQuestionReview, AutoReviewSummary, type AutoReviewData } from '@/components/quiz/AutoReview';
import { VideoRefList } from '@/components/quiz/VideoRefList';
import type { VideoRef } from '@/lib/quiz/videoScenes';
import type { RedPenSegment } from '@/lib/quiz/redpen';
import {
  CheckCircleIcon,
  ClockIcon,
  LockClosedIcon,
  ExclamationTriangleIcon,
  DocumentTextIcon,
} from '@heroicons/react/24/outline';

type HomeworkStatus = 'locked' | 'not_submitted' | 'under_review' | 'needs_revision' | 'passed';

interface HwQuestion {
  id: number;
  question_text: string;
  my_answer: string;
  answered_at: string | null;
  // 選択式（提出→添削）
  choices: string[];
  selected_index: number | null;
  selected_text: string;
  review_comment: string | null;
  review_markup: RedPenSegment[] | null;
  review_video_refs?: VideoRef[] | null;
}
interface HwItem {
  quiz_id: number;
  course_id: number;
  course_title: string;
  title: string;
  quiz_type: 'choice' | 'essay';
  grading_mode: 'auto' | 'review';
  answer_style: 'plain' | 'generated';
  status: HomeworkStatus;
  lock_reason: string | null;
  questions: HwQuestion[];
  review: {
    result: string;
    comment: string | null;
    explanation: string | null;
    reviewed_at: string;
    reviewer_name: string | null;
    /** 署名の完成形（「講師　名前」） */
    reviewer_label?: string | null;
    auto_reviewed?: boolean;
  } | null;
  can_submit: boolean;
}

interface QuizResult {
  quiz_id: number;
  course_id: number;
  course_title: string;
  title: string;
  /** 自動添削（AI の赤ペン・コメント） */
  auto_review: AutoReviewData | null;
  questions: {
    question_id: number;
    question_text: string;
    choices: string[];
    selected_index: number | null;
    selected_text: string;
    explanation: string;
    answered_at: string | null;
  }[];
}

async function authHeaders(): Promise<HeadersInit> {
  const { data: { session } } = await supabase.auth.getSession();
  return {
    'Content-Type': 'application/json',
    Authorization: session?.access_token ? `Bearer ${session.access_token}` : '',
  };
}

const statusMeta: Record<HomeworkStatus, { label: string; cls: string; icon: React.ReactNode }> = {
  locked: { label: '未解放', cls: 'bg-gray-200 text-gray-600', icon: <LockClosedIcon className="w-4 h-4" /> },
  not_submitted: { label: '未提出', cls: 'bg-blue-100 text-blue-700', icon: <DocumentTextIcon className="w-4 h-4" /> },
  under_review: { label: '添削中', cls: 'bg-yellow-100 text-yellow-700', icon: <ClockIcon className="w-4 h-4" /> },
  // 再提出は求めない（2026-12-07）。添削で直したい点があった提出は「添削返却済み」と出す
  needs_revision: { label: '添削返却済み', cls: 'bg-amber-100 text-amber-800', icon: <ExclamationTriangleIcon className="w-4 h-4" /> },
  passed: { label: '合格', cls: 'bg-green-100 text-green-700', icon: <CheckCircleIcon className="w-4 h-4" /> },
};

export default function HomeworkPage() {
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<HwItem[]>([]);
  const [quizResults, setQuizResults] = useState<QuizResult[]>([]);
  const [stampUrl, setStampUrl] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({}); // key: `${quizId}-${questionId}`
  const [submitting, setSubmitting] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/homework', { headers: await authHeaders() });
      const json = await res.json();
      if (res.ok) {
        setItems(json.items || []);
        setQuizResults(json.quizResults || []);
        setStampUrl(json.stampUrl || null);
        // 既存回答を下書きに反映
        const d: Record<string, string> = {};
        (json.items || []).forEach((it: HwItem) => {
          it.questions.forEach((q) => { d[`${it.quiz_id}-${q.id}`] = q.my_answer || ''; });
        });
        setDrafts(d);
      }
    } catch {
      /* ignore */
    }
    setLoading(false);
  }, []);

  useEffect(() => { load(); }, [load]);

  // 講師の添削が返るまで（添削中・作成中の項目があるあいだ）、数秒ごとに読み直す。入力中の下書きは触らない
  const waiting =
    items.some((it) => it.status === 'under_review') || quizResults.some((qr) => qr.auto_review?.status === 'pending');
  useEffect(() => {
    if (!waiting) return;
    let tries = 0;
    const timer = setInterval(async () => {
      tries += 1;
      if (tries > 40) {
        clearInterval(timer);
        return;
      }
      try {
        const res = await fetch('/api/homework', { headers: await authHeaders() });
        if (!res.ok) return;
        const json = await res.json();
        setItems(json.items || []);
        setQuizResults(json.quizResults || []);
      } catch {
        /* 次の読み直しで再試行 */
      }
    }, 8000);
    return () => clearInterval(timer);
  }, [waiting]);

  const submit = async (item: HwItem) => {
    const answers = item.questions.map((q) => ({
      question_id: q.id,
      answer_text: drafts[`${item.quiz_id}-${q.id}`] || '',
    }));
    if (answers.some((a) => a.answer_text.trim() === '')) {
      alert('すべての設問に回答してください');
      return;
    }
    if (!confirm('提出後は添削が返るまで編集できません。提出しますか？')) return;
    setSubmitting(item.quiz_id);
    try {
      const res = await fetch(`/api/quizzes/${item.quiz_id}/submit`, {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({ answers }),
      });
      const json = await res.json();
      if (res.ok) {
        await load();
      } else {
        alert(json.error || '提出に失敗しました');
      }
    } catch {
      alert('提出に失敗しました');
    }
    setSubmitting(null);
  };

  return (
    <AuthGuard>
      <MainLayout>
        <div className="max-w-3xl mx-auto px-4 py-6">
          <div className="flex items-center justify-between mb-1">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">課題（最終テスト・添削）</h1>
            <Link href="/messages" className="text-sm text-blue-600 hover:underline">質問する（質疑応答）</Link>
          </div>
          <p className="text-sm text-gray-500 mb-6">提出した最終テストの内容と、指導者からの添削結果を確認できます。</p>

          {loading ? (
            <div className="py-16 flex justify-center"><LoadingSpinner size="lg" /></div>
          ) : (
            <>
            <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100 mb-3">最終テスト（提出・添削）</h2>
            {items.length === 0 ? (
              <p className="text-sm text-gray-500 py-4">現在、対象の最終テストはありません。</p>
            ) : (
            <div className="space-y-4">
              {items.map((item) => {
                const meta = statusMeta[item.status];
                const isChoice = item.quiz_type === 'choice';
                return (
                  <div key={item.quiz_id} className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
                    <div className="flex items-center justify-between gap-3 mb-2">
                      <div className="min-w-0">
                        <div className="text-xs text-gray-500">{item.course_title}</div>
                        <div className="font-bold text-gray-900 dark:text-gray-100">{item.title}</div>
                      </div>
                      <span className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded whitespace-nowrap ${meta.cls}`}>
                        {meta.icon}{meta.label}
                      </span>
                    </div>

                    {item.status === 'locked' && (
                      <div className="text-sm text-gray-500">
                        先に{item.lock_reason || '前のステップ'}を完了すると受験できます。
                        <Link href={`/courses/${item.course_id}`} className="text-blue-600 hover:underline ml-2">コースを開く</Link>
                      </div>
                    )}

                    {/* 添削結果（添削コメント＋解説＋印鑑） */}
                    {item.review && (
                      <div className={`mb-3 p-3 rounded border text-sm relative ${
                        item.review.result === 'passed' ? 'border-green-300 bg-green-50 text-green-800' : 'border-amber-300 bg-amber-50 text-amber-900'
                      }`}>
                        <div className="font-medium mb-1 pr-16">
                          添削結果: {item.review.result === 'passed' ? '合格' : '復習ポイントあり'}
                          <span className="ml-2 text-xs text-gray-500">{new Date(item.review.reviewed_at).toLocaleString('ja-JP')}</span>
                        </div>
                        {item.review.comment && (
                          <div className="mt-1">
                            <div className="text-xs font-semibold text-gray-500">添削</div>
                            <div className="whitespace-pre-wrap text-gray-700">{item.review.comment}</div>
                          </div>
                        )}
                        {item.review.explanation && (
                          <div className="mt-2">
                            <div className="text-xs font-semibold text-gray-500">解説</div>
                            <div className="whitespace-pre-wrap text-gray-700">{item.review.explanation}</div>
                          </div>
                        )}
                        {(item.review.reviewer_label || item.review.reviewer_name) && (
                          <div className="mt-2 text-right text-red-600 font-bold">{item.review.reviewer_label || `講師　${item.review.reviewer_name}`}</div>
                        )}
                        {stampUrl && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={stampUrl} alt="印" className="absolute top-2 right-2 w-14 h-14 object-contain opacity-90" />
                        )}
                      </div>
                    )}

                    {/* 設問・回答 */}
                    {item.status !== 'locked' && (
                      <div className="space-y-3">
                        {item.questions.map((q, qi) => (
                          <div key={q.id}>
                            <div className="text-sm font-medium text-gray-800 dark:text-gray-200 mb-1">問{qi + 1}. {q.question_text}</div>

                            {isChoice && (item.answer_style === 'generated' || (q.review_markup && q.review_markup.length > 0)) ? (
                              /* 回答文生成：選んだ回答文を表示（添削済みなら赤ペン） */
                              <div>
                                {q.review_markup && q.review_markup.length > 0 ? (
                                  <RedPenView
                                    segments={q.review_markup}
                                    reviewerName={item.review?.reviewer_name}
                                    reviewedAt={item.review?.reviewed_at}
                                    showSignature={false}
                                  />
                                ) : q.selected_text ? (
                                  <div
                                    className="text-[15px] leading-7 text-gray-800 dark:text-gray-200 bg-gray-50 dark:bg-gray-900 rounded p-3 border border-gray-100 dark:border-gray-700"
                                    style={{ fontFamily: '"Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", serif' }}
                                  >
                                    {q.selected_text}
                                  </div>
                                ) : (
                                  <div className="text-sm text-gray-500">（未回答）</div>
                                )}
                                {q.review_comment && (
                                  <div className="text-xs text-gray-600 dark:text-gray-400 whitespace-pre-wrap mt-1">添削：{q.review_comment}</div>
                                )}
                              </div>
                            ) : isChoice ? (
                              /* 選択式：提出内容は読み取り専用。回答・再提出はテストページで行う */
                              <div className="space-y-1">
                                {q.choices.map((c, ci) => {
                                  const selected = q.selected_index === ci;
                                  return (
                                    <div
                                      key={ci}
                                      className={`text-sm rounded border px-2 py-1 ${
                                        selected
                                          ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 text-gray-900 dark:text-gray-100'
                                          : 'border-gray-100 dark:border-gray-700 text-gray-600 dark:text-gray-400'
                                      }`}
                                    >
                                      {ci + 1}. {c}
                                      {selected && <span className="ml-2 text-xs text-blue-600">あなたの回答</span>}
                                    </div>
                                  );
                                })}
                                {q.selected_index === null && (
                                  <div className="text-sm text-gray-500">（未回答）</div>
                                )}
                                {q.review_comment && (
                                  <div className="text-xs text-gray-600 dark:text-gray-400 whitespace-pre-wrap mt-1">
                                    添削：{q.review_comment}
                                  </div>
                                )}
                              </div>
                            ) : item.can_submit ? (
                              <textarea
                                className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 text-sm"
                                rows={4}
                                value={drafts[`${item.quiz_id}-${q.id}`] ?? ''}
                                onChange={(e) => setDrafts({ ...drafts, [`${item.quiz_id}-${q.id}`]: e.target.value })}
                                placeholder="回答を入力"
                              />
                            ) : (
                              <>
                                {q.review_markup && q.review_markup.length > 0 ? (
                                  <RedPenView
                                    segments={q.review_markup}
                                    reviewerName={item.review?.reviewer_name}
                                    reviewedAt={item.review?.reviewed_at}
                                    showSignature={false}
                                  />
                                ) : (
                                  <div className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap bg-gray-50 dark:bg-gray-900 rounded p-2 border border-gray-100 dark:border-gray-700">
                                    {q.my_answer || '（未回答）'}
                                  </div>
                                )}
                                {q.review_comment && (
                                  <div className="text-xs text-gray-600 dark:text-gray-400 whitespace-pre-wrap mt-1">
                                    添削：{q.review_comment}
                                  </div>
                                )}
                              </>
                            )}
                            {/* 動画で見直すとよい場面（添削に含まれるとき） */}
                            <VideoRefList refs={q.review_video_refs} courseId={item.course_id} />
                          </div>
                        ))}

                        {item.can_submit && (
                          <div className="flex justify-end">
                            {isChoice ? (
                              <Link href={`/courses/${item.course_id}/quiz/${item.quiz_id}`}>
                                <Button size="sm">
                                  テストページで回答する
                                </Button>
                              </Link>
                            ) : (
                              <Button size="sm" onClick={() => submit(item)} loading={submitting === item.quiz_id}>
                                提出する
                              </Button>
                            )}
                          </div>
                        )}
                        {item.status === 'under_review' && (
                          <p className="text-xs text-gray-500">添削中です。講師の添削が返るまでお待ちください（この画面は自動で更新されます）。</p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            )}

            {/* 小テストの回答（問題・選択した回答・解説）。正誤は表示しない */}
            {quizResults.length > 0 && (
              <div className="mt-8">
                <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100 mb-3">小テストの回答</h2>
                <div className="space-y-4">
                  {quizResults.map((qr) => (
                    <div key={qr.quiz_id} className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4">
                      <div className="text-xs text-gray-500">{qr.course_title}</div>
                      <div className="font-bold text-gray-900 dark:text-gray-100 mb-3">{qr.title}</div>
                      {qr.auto_review && (
                        <div className="mb-3">
                          <AutoReviewSummary data={qr.auto_review} />
                        </div>
                      )}
                      <div className="space-y-3">
                        {qr.questions.map((q, qi) => (
                          <div key={qi} className="border border-gray-100 dark:border-gray-700 rounded p-3">
                            <div className="text-sm font-medium text-gray-800 dark:text-gray-200 mb-1">問{qi + 1}. {q.question_text}</div>
                            <div className="text-sm text-gray-700 dark:text-gray-300">
                              あなたの回答：{q.selected_text || '（未回答）'}
                            </div>
                            {qr.auto_review && (
                              <AutoQuestionReview data={qr.auto_review} questionId={q.question_id} courseId={qr.course_id} />
                            )}
                            {q.explanation && (
                              <div className="text-xs text-gray-600 dark:text-gray-400 mt-1">解説：{q.explanation}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            </>
          )}
        </div>
      </MainLayout>
    </AuthGuard>
  );
}
