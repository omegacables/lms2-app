'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { MainLayout } from '@/components/layout/MainLayout';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { RedPenView } from '@/components/quiz/RedPenView';
import { supabase } from '@/lib/database/supabase';
import { useAuth } from '@/stores/auth';
import { revertSegment, type RedPenSegment } from '@/lib/quiz/redpen';
import { CheckCircleIcon, ClockIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';
import { QuizAutoReviewsPanel } from '@/components/admin/QuizAutoReviewsPanel';
import { AutoReviewRetryBanner } from '@/components/admin/AutoReviewRetryBanner';
import { VideoRefList } from '@/components/quiz/VideoRefList';
import type { VideoRef } from '@/lib/quiz/videoScenes';

interface SubQuestion {
  id: number;
  question_text: string;
  answer_text: string;
  // 選択式（提出→添削）
  choices: string[];
  correct_index: number | null;
  explanation: string;
  selected_index: number | null;
  selected_text: string;
}
interface QuestionReview {
  question_id: number;
  is_correct: boolean | null;
  comment: string | null;
  markup?: RedPenSegment[] | null;
  /** 動画で見直すとよい場面（AI が選んだもの） */
  video_refs?: VideoRef[] | null;
}
interface Submission {
  quiz_id: number;
  user_id: string;
  student_name: string;
  company: string;
  course_id: number;
  course_title: string;
  quiz_title: string;
  quiz_type: 'choice' | 'essay';
  grading_mode: 'auto' | 'review';
  answer_style: 'plain' | 'generated';
  submitted_at: string;
  status: 'pending' | 'passed' | 'needs_revision';
  questions: SubQuestion[];
  latest_review: {
    result: string;
    review_comment: string | null;
    explanation?: string | null;
    question_reviews?: QuestionReview[];
    /** 署名（「講師　名前」） */
    signature?: string | null;
    auto_reviewed?: boolean;
    /** 'auto' = 自動添削（講師が未確認） / 'confirmed' = 自動添削を講師が確認済み / 'manual' = 講師が添削 */
    origin?: 'auto' | 'confirmed' | 'manual';
    /** 添削した講師、または自動添削を確認した講師の名前 */
    reviewer_name?: string | null;
    reviewed_at: string;
  } | null;
}

interface Mark {
  comment: string;
  markup: RedPenSegment[] | null;
  video_refs?: VideoRef[] | null;
}

async function authHeaders(): Promise<HeadersInit> {
  const { data: { session } } = await supabase.auth.getSession();
  return {
    'Content-Type': 'application/json',
    Authorization: session?.access_token ? `Bearer ${session.access_token}` : '',
  };
}

const statusMeta: Record<string, { label: string; cls: string; icon: React.ReactNode }> = {
  pending: { label: '添削待ち', cls: 'bg-yellow-100 text-yellow-700', icon: <ClockIcon className="w-4 h-4" /> },
  passed: { label: '合格', cls: 'bg-green-100 text-green-700', icon: <CheckCircleIcon className="w-4 h-4" /> },
  needs_revision: { label: '要再提出', cls: 'bg-red-100 text-red-700', icon: <ExclamationTriangleIcon className="w-4 h-4" /> },
};

/** 添削対象の文章（選択式は選んだ回答文、記述式は記述） */
const targetText = (s: Submission, q: SubQuestion) => (s.quiz_type === 'choice' ? q.selected_text : q.answer_text);

export default function AdminEssayReviewsPage() {
  const { user } = useAuth();
  const myName = user?.profile?.display_name || user?.email || '';

  // 最終テストの添削 / 小テストの自動添削
  const [mode, setMode] = useState<'final' | 'auto'>('final');
  // まとめて作り直した後に一覧を読み直すためのキー
  const [refreshKey, setRefreshKey] = useState(0);
  const [filter, setFilter] = useState<'pending' | 'auto' | 'all'>('pending');
  // まとめて確認する自動添削（key: quiz_id-user_id）
  const [autoSelected, setAutoSelected] = useState<Set<string>>(new Set());
  const [bulkConfirming, setBulkConfirming] = useState(false);
  const [loading, setLoading] = useState(true);
  const [subs, setSubs] = useState<Submission[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [explanation, setExplanation] = useState('');
  const [marks, setMarks] = useState<Record<number, Mark>>({}); // key: question_id
  const [saving, setSaving] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiUsed, setAiUsed] = useState(false);
  const [aiResult, setAiResult] = useState<'passed' | 'needs_revision' | null>(null);
  // 下書き生成中に別の提出を開いた場合、古い結果で上書きしないための現在の行
  const openKeyRef = useRef<string | null>(null);

  const load = useCallback(async (f: 'pending' | 'auto' | 'all') => {
    setLoading(true);
    setAutoSelected(new Set());
    try {
      const res = await fetch(`/api/admin/essay-reviews?status=${f}`, { headers: await authHeaders() });
      const json = await res.json();
      if (res.ok) setSubs(json.submissions || []);
      else alert(json.error || '取得に失敗しました');
    } catch {
      alert('取得に失敗しました');
    }
    setLoading(false);
  }, []);

  useEffect(() => { load(filter); }, [filter, load]);

  const keyOf = (s: Submission) => `${s.quiz_id}-${s.user_id}`;

  const generateAiDraft = async (s: Submission) => {
    const requestKey = keyOf(s);
    setAiLoading(true);
    try {
      const res = await fetch('/api/admin/essay-reviews/ai-draft', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({ quiz_id: s.quiz_id, user_id: s.user_id }),
      });
      const json = await res.json();
      if (openKeyRef.current !== requestKey) return; // すでに別の提出を開いている
      if (res.ok) {
        setComment(json.comment || '');
        setExplanation(json.explanation || '');
        setAiResult(json.result === 'passed' ? 'passed' : json.result === 'needs_revision' ? 'needs_revision' : null);
        const byQ = new Map<number, QuestionReview>(
          (json.question_reviews || []).map((r: QuestionReview) => [r.question_id, r])
        );
        setMarks((prev) => {
          const next: Record<number, Mark> = { ...prev };
          s.questions.forEach((q) => {
            const r = byQ.get(q.id);
            if (!r) return;
            next[q.id] = {
              comment: r.comment || '',
              markup: r.markup && r.markup.length > 0 ? r.markup : null,
              video_refs: r.video_refs && r.video_refs.length > 0 ? r.video_refs : null,
            };
          });
          return next;
        });
        setAiUsed(true);
      } else {
        alert(json.error || 'AI下書きの生成に失敗しました');
      }
    } catch {
      alert('AI下書きの生成に失敗しました');
    }
    setAiLoading(false);
  };

  const openRow = (s: Submission) => {
    const k = keyOf(s);
    if (expanded === k) { setExpanded(null); openKeyRef.current = null; return; }
    setExpanded(k);
    openKeyRef.current = k;
    setAiUsed(false);
    setAiResult(null);

    // 添削待ち（＝新しい提出）は前回の添削を引き継がない。添削済みを開き直したときは返却内容を表示する
    const keepPrevious = s.status !== 'pending';
    setComment(keepPrevious ? s.latest_review?.review_comment || '' : '');
    setExplanation(keepPrevious ? s.latest_review?.explanation || '' : '');

    const prev = new Map<number, QuestionReview>(
      (s.latest_review?.question_reviews || []).map((r) => [r.question_id, r])
    );
    const init: Record<number, Mark> = {};
    s.questions.forEach((q) => {
      const p = keepPrevious ? prev.get(q.id) : undefined;
      init[q.id] = {
        comment: p?.comment || '',
        markup: p?.markup && p.markup.length > 0 ? p.markup : null,
        video_refs: p?.video_refs && p.video_refs.length > 0 ? p.video_refs : null,
      };
    });
    setMarks(init);

    // 添削待ちは開いた時点で赤ペンの下書きを作る（最終確定は講師が返却ボタンで行う）
    if (s.status === 'pending') generateAiDraft(s);
  };

  const setMark = (questionId: number, patch: Partial<Mark>) => {
    setMarks((m) => ({
      ...m,
      [questionId]: { ...(m[questionId] || { comment: '', markup: null }), ...patch },
    }));
  };

  const editNote = (questionId: number, index: number, note: string) => {
    const current = marks[questionId]?.markup;
    if (!current) return;
    const next = current.map((sg, i) => (i === index ? { ...sg, note } : sg));
    setMark(questionId, { markup: next });
  };

  const revertMark = (questionId: number, index: number) => {
    const current = marks[questionId]?.markup;
    if (!current) return;
    setMark(questionId, { markup: revertSegment(current, index) });
  };

  /** 自動添削で返却済み・講師がまだ確認していないものか */
  const isAutoUnconfirmed = (s: Submission) => s.status !== 'pending' && !!s.latest_review?.auto_reviewed;

  const toggleAutoSelected = (k: string) =>
    setAutoSelected((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  /** 選んだ自動添削を、内容を確認したものとして記録する（返却内容・合否・受講者に見える署名は変わらない） */
  const confirmSelectedAuto = async () => {
    const targets = subs.filter((s) => autoSelected.has(keyOf(s)) && isAutoUnconfirmed(s));
    if (targets.length === 0) return;
    if (!confirm(`選択した ${targets.length} 件の自動添削を、確認済みにします（確認者：${myName}）。返却した内容と合否は変わりません。よろしいですか？`)) return;
    setBulkConfirming(true);
    try {
      const res = await fetch('/api/admin/essay-reviews/confirm-auto', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({ items: targets.map((s) => ({ quiz_id: s.quiz_id, user_id: s.user_id })) }),
      });
      const json = await res.json();
      if (!res.ok) alert(json.error || '確認に失敗しました');
      else if (json.skipped) alert(`${json.confirmed}件を確認済みにしました（${json.skipped}件は新しい提出があるなどの理由で確認できませんでした）`);
      load(filter);
    } catch {
      alert('確認に失敗しました');
    }
    setBulkConfirming(false);
  };

  const submitReview = async (s: Submission, result: 'passed' | 'needs_revision', confirmAuto = false) => {
    if (result === 'needs_revision' && !comment.trim()) {
      alert('要再提出の場合はコメントを入力してください');
      return;
    }
    // 正誤は付けない仕様（設問ごとはコメントと赤ペンのみ）
    const question_reviews = s.questions.map((q) => ({
      question_id: q.id,
      is_correct: null,
      comment: marks[q.id]?.comment || null,
      markup: marks[q.id]?.markup || null,
      video_refs: marks[q.id]?.video_refs || null,
    }));
    setSaving(true);
    try {
      const res = await fetch('/api/admin/essay-reviews', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({
          quiz_id: s.quiz_id,
          user_id: s.user_id,
          result,
          review_comment: comment,
          explanation,
          question_reviews,
          ai_assisted: aiUsed,
          confirm_auto: confirmAuto,
        }),
      });
      const json = await res.json();
      if (res.ok) {
        setExpanded(null);
        setComment('');
        setExplanation('');
        setMarks({});
        setAiUsed(false);
        setAiResult(null);
        load(filter);
      } else {
        alert(json.error || '添削の保存に失敗しました');
      }
    } catch {
      alert('添削の保存に失敗しました');
    }
    setSaving(false);
  };

  return (
    <AuthGuard requiredRoles={['admin', 'instructor']}>
      <MainLayout>
        <div className="max-w-4xl mx-auto px-4 py-6">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-3">添削</h1>
          <AutoReviewRetryBanner onDone={() => { setRefreshKey((k) => k + 1); load(filter); }} />
          <div className="mb-5 inline-flex rounded-lg border border-gray-200 dark:border-gray-700 p-1 bg-gray-50 dark:bg-gray-800">
            <button
              className={`px-4 py-1.5 text-sm rounded-md ${mode === 'final' ? 'bg-white dark:bg-gray-900 shadow text-blue-600 font-medium' : 'text-gray-500'}`}
              onClick={() => setMode('final')}
            >最終テストの添削</button>
            <button
              className={`px-4 py-1.5 text-sm rounded-md ${mode === 'auto' ? 'bg-white dark:bg-gray-900 shadow text-blue-600 font-medium' : 'text-gray-500'}`}
              onClick={() => setMode('auto')}
            >小テストの自動添削</button>
          </div>

          {mode === 'auto' ? (
            <QuizAutoReviewsPanel key={refreshKey} />
          ) : (
          <>
          <p className="text-sm text-gray-500 mb-6">
            最終テストは提出されると、自動で添削してコースの担当講師の署名（「講師　名前」）で返却します。
            「自動添削（未確認）」で内容を確認すると、確認者としてあなたの名前が記録と学習記録PDFに残ります（まとめて確認もできます。受講者に見える署名は変わりません）。
            自動添削ができなかった提出は「添削待ち」に残ります。開くとAIが赤ペン添削の下書きを作成するので、内容を確認・修正して返却してください（あなたの名前で署名されます）。
          </p>

          <div className="border-b border-gray-200 dark:border-gray-700 mb-6 flex gap-4">
            <button className={`pb-2 text-sm font-medium ${filter === 'pending' ? 'border-b-2 border-blue-600 text-blue-600' : 'text-gray-500'}`} onClick={() => setFilter('pending')}>添削待ち</button>
            <button className={`pb-2 text-sm font-medium ${filter === 'auto' ? 'border-b-2 border-blue-600 text-blue-600' : 'text-gray-500'}`} onClick={() => setFilter('auto')}>自動添削（未確認）</button>
            <button className={`pb-2 text-sm font-medium ${filter === 'all' ? 'border-b-2 border-blue-600 text-blue-600' : 'text-gray-500'}`} onClick={() => setFilter('all')}>すべて</button>
          </div>

          {!loading && subs.some(isAutoUnconfirmed) && (
            <div className="flex flex-wrap items-center gap-3 mb-3">
              <label className="inline-flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300">
                <input
                  type="checkbox"
                  checked={subs.filter(isAutoUnconfirmed).every((s) => autoSelected.has(keyOf(s)))}
                  onChange={(e) =>
                    setAutoSelected(e.target.checked ? new Set(subs.filter(isAutoUnconfirmed).map(keyOf)) : new Set())
                  }
                />
                自動添削（未確認）をすべて選択
              </label>
              <Button size="sm" onClick={confirmSelectedAuto} disabled={autoSelected.size === 0} loading={bulkConfirming}>
                選択したものを確認済みにする{autoSelected.size > 0 ? `（${autoSelected.size}件）` : ''}
              </Button>
            </div>
          )}

          {loading ? (
            <div className="py-16 flex justify-center"><LoadingSpinner size="lg" /></div>
          ) : subs.length === 0 ? (
            <p className="text-sm text-gray-500 py-8 text-center">
              {filter === 'pending' ? '添削待ちの提出はありません。' : filter === 'auto' ? '未確認の自動添削はありません。' : '提出はありません。'}
            </p>
          ) : (
            <div className="space-y-3">
              {subs.map((s) => {
                const k = keyOf(s);
                const meta = statusMeta[s.status];
                const isChoice = s.quiz_type === 'choice';
                const autoUnconfirmed = isAutoUnconfirmed(s);
                // 合格で返却済みでも、自動添削（未確認）は内容を確認・修正できる
                const editableDraft = s.status !== 'passed' || autoUnconfirmed;
                const origin = s.latest_review?.origin;
                return (
                  <div key={k} className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
                    <div className="flex items-center">
                    {autoUnconfirmed && (
                      <label className="pl-4 py-4 flex items-center" title="まとめて確認する">
                        <input type="checkbox" checked={autoSelected.has(k)} onChange={() => toggleAutoSelected(k)} />
                      </label>
                    )}
                    <button className="flex-1 min-w-0 flex items-center justify-between gap-3 p-4 text-left" onClick={() => openRow(s)}>
                      <div className="min-w-0">
                        <div className="font-medium text-gray-900 dark:text-gray-100">{s.student_name} <span className="text-xs text-gray-500">{s.company}</span></div>
                        <div className="text-xs text-gray-500">
                          {s.course_title} ／ {s.quiz_title}
                          <span className="ml-1">（{isChoice ? '選択式' : '記述式'}）</span>
                          ／ 提出 {new Date(s.submitted_at).toLocaleString('ja-JP')}
                        </div>
                      </div>
                      <span className="flex items-center gap-2">
                        {s.status !== 'pending' && s.latest_review && origin && origin !== 'manual' && (
                          <span className="text-xs text-rose-600 whitespace-nowrap">
                            {s.latest_review.signature || '講師'}
                            <span className="ml-1 text-gray-500">
                              {origin === 'confirmed' ? `（自動添削・確認：${s.latest_review.reviewer_name || ''}）` : '（自動添削・未確認）'}
                            </span>
                          </span>
                        )}
                        <span className={`inline-flex items-center gap-1 text-xs px-2 py-1 rounded whitespace-nowrap ${meta.cls}`}>{meta.icon}{meta.label}</span>
                      </span>
                    </button>
                    </div>

                    {expanded === k && (
                      <div className="px-4 pb-4 border-t border-gray-100 dark:border-gray-700 pt-4 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-xs text-gray-500">
                            {aiLoading
                              ? 'AIが赤ペン添削の下書きを作成しています…（30秒ほどかかります）'
                              : aiUsed
                              ? `AIの下書きを表示中${aiResult ? `（合否案: ${aiResult === 'passed' ? '合格' : '要再提出'}）` : ''}。確認・修正してから返却してください。`
                              : ''}
                          </div>
                          {editableDraft && (
                            <Button variant="outline" size="sm" onClick={() => generateAiDraft(s)} loading={aiLoading}>
                              ✨ AIで赤ペン添削を作り直す
                            </Button>
                          )}
                        </div>

                        {s.questions.map((q, qi) => {
                          const mark = marks[q.id] || { comment: '', markup: null };
                          const text = targetText(s, q);
                          return (
                            <div key={q.id} className="rounded border border-gray-100 dark:border-gray-700 p-3">
                              <div className="text-sm font-medium text-gray-800 dark:text-gray-200 mb-2">問{qi + 1}. {q.question_text}</div>

                              <div className="text-xs text-gray-500 mb-1">受講者の回答{isChoice ? '（選んだ回答文）' : ''}</div>
                              {mark.markup ? (
                                <RedPenView
                                  segments={mark.markup}
                                  reviewerName={myName}
                                  reviewedAt={new Date().toISOString()}
                                  showSignature={false}
                                  editable={editableDraft ? {
                                    onNoteChange: (i, note) => editNote(q.id, i, note),
                                    onRevert: (i) => revertMark(q.id, i),
                                  } : undefined}
                                />
                              ) : (
                                <div
                                  className="text-[15px] leading-7 text-gray-800 dark:text-gray-200 whitespace-pre-wrap bg-gray-50 dark:bg-gray-900 rounded p-3 border border-gray-100 dark:border-gray-700"
                                  style={{ fontFamily: '"Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", serif' }}
                                >
                                  {text || '（未回答）'}
                                </div>
                              )}

                              {/* 動画で見直すとよい場面（AI が選んだもの。受講者にも表示される） */}
                              <VideoRefList refs={mark.video_refs} />

                              {isChoice && (
                                <details className="mt-2">
                                  <summary className="text-xs text-gray-500 cursor-pointer">回答パターンと正答（参考）</summary>
                                  <div className="space-y-1 mt-2">
                                    {q.choices.map((c, ci) => (
                                      <div
                                        key={ci}
                                        className={`text-xs rounded border px-2 py-1 flex items-center gap-2 ${
                                          q.selected_index === ci
                                            ? 'border-blue-500 bg-blue-50 dark:bg-blue-900/20 text-gray-900 dark:text-gray-100'
                                            : 'border-gray-100 dark:border-gray-700 text-gray-600 dark:text-gray-400'
                                        }`}
                                      >
                                        <span>{ci + 1}. {c}</span>
                                        {q.selected_index === ci && <span className="text-blue-600 whitespace-nowrap">受講者が選んだ内容</span>}
                                        {q.correct_index === ci && <span className="text-green-600 ml-auto whitespace-nowrap">正答</span>}
                                      </div>
                                    ))}
                                    {q.explanation && <div className="text-xs text-gray-500 mt-1">登録済みの解説：{q.explanation}</div>}
                                  </div>
                                </details>
                              )}

                              {s.questions.length > 1 && (
                                <textarea
                                  className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 text-sm"
                                  rows={2}
                                  value={mark.comment}
                                  onChange={(e) => setMark(q.id, { comment: e.target.value })}
                                  placeholder="この設問への添削コメント（任意）"
                                />
                              )}
                            </div>
                          );
                        })}

                        <div>
                          <label className="block text-xs text-gray-500 mb-1">添削コメント（全体）</label>
                          <textarea
                            className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 text-sm"
                            rows={5}
                            value={comment}
                            onChange={(e) => setComment(e.target.value)}
                            placeholder="添削コメントを入力（要再提出の場合は必須）"
                          />
                          {autoUnconfirmed ? (
                            <div className="text-right text-red-600 font-bold text-sm mt-1">
                              {s.latest_review?.signature || '講師'}
                              <span className="ml-1 text-xs font-normal text-gray-500">
                                （自動添削。確認すると確認者としてあなたの名前が記録に残ります。受講者に見える署名は変わりません）
                              </span>
                            </div>
                          ) : s.status === 'passed' && s.latest_review?.signature ? (
                            <div className="text-right text-red-600 font-bold text-sm mt-1">
                              {s.latest_review.signature}
                              {origin === 'confirmed' && (
                                <span className="ml-1 text-xs font-normal text-gray-500">（自動添削・確認：{s.latest_review.reviewer_name || ''}）</span>
                              )}
                            </div>
                          ) : myName && (
                            <div className="text-right text-red-600 font-bold text-sm mt-1">講師　{myName}</div>
                          )}
                        </div>
                        <div>
                          <label className="block text-xs text-gray-500 mb-1">解説（押さえるべきポイント）</label>
                          <textarea
                            className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 text-sm"
                            rows={3}
                            value={explanation}
                            onChange={(e) => setExplanation(e.target.value)}
                            placeholder="解説を入力"
                          />
                        </div>

                        {autoUnconfirmed ? (
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            {s.status === 'passed' ? (
                              <Button size="sm" onClick={() => submitReview(s, 'passed', true)} loading={saving} disabled={aiLoading}>
                                確認済みにする（合格のまま）
                              </Button>
                            ) : (
                              <>
                                <Button variant="outline" size="sm" onClick={() => submitReview(s, 'passed', true)} loading={saving} disabled={aiLoading}>
                                  合格に変えて返却
                                </Button>
                                <Button size="sm" onClick={() => submitReview(s, 'needs_revision', true)} loading={saving} disabled={aiLoading}>
                                  確認済みにする（要再提出のまま）
                                </Button>
                              </>
                            )}
                          </div>
                        ) : s.status === 'passed' ? (
                          <p className="text-sm text-green-700">この受講者は合格済みです。</p>
                        ) : (
                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <Button variant="destructive" size="sm" onClick={() => submitReview(s, 'needs_revision')} loading={saving} disabled={aiLoading}>
                              要再提出で返却
                            </Button>
                            <Button size="sm" onClick={() => submitReview(s, 'passed')} loading={saving} disabled={aiLoading}>
                              合格で返却
                            </Button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          </>
          )}
        </div>
      </MainLayout>
    </AuthGuard>
  );
}
