'use client';

import { useState, useEffect, useCallback } from 'react';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { MainLayout } from '@/components/layout/MainLayout';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { supabase } from '@/lib/database/supabase';
import { downloadCSV } from '@/lib/utils/csv';
import { AiInstructorsPanel, type AiInstructorRow } from '@/components/admin/AiInstructorsPanel';
import {
  PlusIcon,
  PencilIcon,
  TrashIcon,
  ArrowUpTrayIcon,
  DocumentArrowDownIcon,
  CheckCircleIcon,
  EyeSlashIcon,
} from '@heroicons/react/24/outline';

interface CourseOpt { id: number; title: string; }
interface VideoOpt { id: number; title: string; order_index: number; }
interface QuizRow {
  id: number;
  course_id: number;
  after_video_id: number | null;
  title: string;
  quiz_type: 'choice' | 'essay';
  grading_mode: 'auto' | 'review';
  answer_style: 'plain' | 'generated';
  status: 'draft' | 'published';
  sort_order: number;
  question_count: number;
}
interface QuestionDraft {
  question_text: string;
  choices: string[];
  correct_index: number | null;
  explanation: string;
}
interface AttemptRow {
  id: number;
  user_id: string;
  user_name: string;
  company: string;
  quiz_id: number;
  quiz_title: string;
  quiz_type: string;
  question_text: string;
  selected_text: string;
  answer_text: string | null;
  attempt_no: number;
  answered_at: string;
}

async function authHeaders(): Promise<HeadersInit> {
  const { data: { session } } = await supabase.auth.getSession();
  return {
    'Content-Type': 'application/json',
    Authorization: session?.access_token ? `Bearer ${session.access_token}` : '',
  };
}

export default function AdminQuizzesPage() {
  const [tab, setTab] = useState<'manage' | 'attempts' | 'instructors'>('manage');
  // 添削の担当講師（自動添削の署名。最大5名）
  const [aiInstructors, setAiInstructors] = useState<AiInstructorRow[]>([]);
  const [aiInstructorMax, setAiInstructorMax] = useState(5);
  const [courses, setCourses] = useState<CourseOpt[]>([]);
  const [courseId, setCourseId] = useState<number | null>(null);
  const [videos, setVideos] = useState<VideoOpt[]>([]);
  const [quizzes, setQuizzes] = useState<QuizRow[]>([]);
  const [loading, setLoading] = useState(false);

  // クイズ作成モーダル
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newType, setNewType] = useState<'choice' | 'essay'>('choice');
  // 'auto' = 回答で通過（小テスト） / 'review' = 提出→自動で添削して合否を返却
  const [newGradingMode, setNewGradingMode] = useState<'auto' | 'review'>('auto');
  // 'plain' = 選択肢をそのまま表示 / 'generated' = 受験ごとに回答文を生成して提示
  const [newAnswerStyle, setNewAnswerStyle] = useState<'plain' | 'generated'>('plain');
  const [newAfterVideo, setNewAfterVideo] = useState<string>('end'); // 'end' or video id

  // 設問エディタ
  const [editingQuiz, setEditingQuiz] = useState<QuizRow | null>(null);
  const [questionDrafts, setQuestionDrafts] = useState<QuestionDraft[]>([]);
  const [savingQuestions, setSavingQuestions] = useState(false);

  // CSVインポート
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<string | null>(null);

  // 回答状況
  const [attempts, setAttempts] = useState<AttemptRow[]>([]);
  const [attemptsLoading, setAttemptsLoading] = useState(false);
  const [attemptUserFilter, setAttemptUserFilter] = useState(''); // user_id（空=すべて）
  const [attemptQuizFilter, setAttemptQuizFilter] = useState(''); // quiz_id（空=すべて）
  const [selectedAttemptIds, setSelectedAttemptIds] = useState<Set<number>>(new Set());
  const [deletingAttempts, setDeletingAttempts] = useState(false);

  // コース設定（通信制モード ON/OFF ほか）
  const [settings, setSettings] = useState<{
    test_required: boolean;
    standard_learning_minutes: number | null;
    standard_learning_period: string | null;
    training_type_note: string | null;
    ai_instructor_id: number | null;
  } | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  // コース一覧の取得
  useEffect(() => {
    (async () => {
      const { data } = await supabase.from('courses').select('id, title').order('order_index', { ascending: true });
      setCourses(data || []);
      if (data && data.length > 0) setCourseId(data[0].id);
    })();
  }, []);

  const loadCourseData = useCallback(async (cid: number) => {
    setLoading(true);
    const { data: vids } = await supabase
      .from('videos')
      .select('id, title, order_index')
      .eq('course_id', cid)
      .order('order_index', { ascending: true });
    setVideos(vids || []);

    try {
      const res = await fetch(`/api/admin/quizzes?courseId=${cid}`, { headers: await authHeaders() });
      const json = await res.json();
      if (res.ok) setQuizzes(json.quizzes || []);
      else alert(json.error || 'クイズ取得に失敗しました');
    } catch {
      alert('クイズ取得に失敗しました');
    }

    // コース設定を取得
    try {
      const sres = await fetch(`/api/admin/courses/${cid}/settings`, { headers: await authHeaders() });
      const sjson = await sres.json();
      if (sres.ok) {
        setSettings({
          test_required: !!sjson.settings.test_required,
          standard_learning_minutes: sjson.settings.standard_learning_minutes,
          standard_learning_period: sjson.settings.standard_learning_period,
          training_type_note: sjson.settings.training_type_note,
          ai_instructor_id: sjson.settings.ai_instructor_id ?? null,
        });
      }
    } catch {
      /* 設定取得失敗時はパネル非表示 */
    }
    setLoading(false);
  }, []);

  const saveSettings = async (patch: Partial<NonNullable<typeof settings>>) => {
    if (!courseId || !settings) return;
    setSavingSettings(true);
    const res = await fetch(`/api/admin/courses/${courseId}/settings`, {
      method: 'PATCH',
      headers: await authHeaders(),
      body: JSON.stringify(patch),
    });
    const json = await res.json();
    setSavingSettings(false);
    if (res.ok) {
      setSettings({
        test_required: !!json.settings.test_required,
        standard_learning_minutes: json.settings.standard_learning_minutes,
        standard_learning_period: json.settings.standard_learning_period,
        training_type_note: json.settings.training_type_note,
        ai_instructor_id: json.settings.ai_instructor_id ?? null,
      });
    } else {
      alert(json.error || '設定の保存に失敗しました');
    }
  };

  useEffect(() => {
    if (courseId) loadCourseData(courseId);
  }, [courseId, loadCourseData]);

  // --- 講師 ---
  const loadAiInstructors = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/ai-instructors', { headers: await authHeaders() });
      const json = await res.json();
      if (res.ok) {
        setAiInstructors(json.instructors || []);
        setAiInstructorMax(json.max || 5);
      }
    } catch {
      /* 取得に失敗しても他の操作は続けられる */
    }
  }, []);

  useEffect(() => { loadAiInstructors(); }, [loadAiInstructors]);

  const videoTitle = (id: number | null) => {
    if (id === null) return 'コース末（最終テスト位置）';
    const v = videos.find((x) => x.id === id);
    return v ? `${v.title} の直後` : `動画#${id} の直後`;
  };

  // --- クイズ作成 ---
  const createQuiz = async () => {
    if (!courseId || !newTitle.trim()) return;
    const res = await fetch('/api/admin/quizzes', {
      method: 'POST',
      headers: await authHeaders(),
      body: JSON.stringify({
        course_id: courseId,
        title: newTitle.trim(),
        quiz_type: newType,
        grading_mode: newType === 'essay' ? 'review' : newGradingMode,
        answer_style: newType === 'essay' ? 'plain' : newAnswerStyle,
        after_video_id: newAfterVideo === 'end' ? null : Number(newAfterVideo),
      }),
    });
    const json = await res.json();
    if (res.ok) {
      setShowCreate(false);
      setNewTitle('');
      setNewAfterVideo('end');
      setNewType('choice');
      setNewGradingMode('auto');
      setNewAnswerStyle('plain');
      loadCourseData(courseId);
    } else {
      alert(json.error || '作成に失敗しました');
    }
  };

  // --- 採点方式の切替（選択式のみ。回答で通過 <-> 提出→添削）---
  const changeAnswerStyle = async (q: QuizRow, style: 'plain' | 'generated') => {
    const res = await fetch(`/api/admin/quizzes/${q.id}`, {
      method: 'PATCH',
      headers: await authHeaders(),
      body: JSON.stringify({ answer_style: style }),
    });
    const json = await res.json();
    if (res.ok) loadCourseData(courseId!);
    else alert(json.error || '更新に失敗しました');
  };

  const changeGradingMode = async (q: QuizRow, mode: 'auto' | 'review') => {
    const res = await fetch(`/api/admin/quizzes/${q.id}`, {
      method: 'PATCH',
      headers: await authHeaders(),
      body: JSON.stringify({ grading_mode: mode }),
    });
    const json = await res.json();
    if (res.ok) loadCourseData(courseId!);
    else alert(json.error || '更新に失敗しました');
  };

  // --- 公開切替 ---
  const togglePublish = async (q: QuizRow) => {
    const next = q.status === 'published' ? 'draft' : 'published';
    const res = await fetch(`/api/admin/quizzes/${q.id}`, {
      method: 'PATCH',
      headers: await authHeaders(),
      body: JSON.stringify({ status: next }),
    });
    const json = await res.json();
    if (res.ok) loadCourseData(courseId!);
    else alert(json.error || '更新に失敗しました');
  };

  // --- 削除 ---
  const deleteQuiz = async (q: QuizRow) => {
    if (!confirm(`クイズ「${q.title}」を削除しますか？`)) return;
    const res = await fetch(`/api/admin/quizzes/${q.id}`, {
      method: 'DELETE',
      headers: await authHeaders(),
    });
    const json = await res.json();
    if (res.ok) loadCourseData(courseId!);
    else alert(json.error || '削除に失敗しました');
  };

  // --- 設問エディタを開く ---
  const openEditor = async (q: QuizRow) => {
    const res = await fetch(`/api/admin/quizzes/${q.id}`, { headers: await authHeaders() });
    const json = await res.json();
    if (!res.ok) { alert(json.error || '取得に失敗しました'); return; }
    const drafts: QuestionDraft[] = (json.questions || []).map((qq: any) => ({
      question_text: qq.question_text || '',
      // 回答パターンは4つより多いことがある（受験ごとに4つを選んで出す）。読み込みで切り捨てない
      choices:
        q.quiz_type === 'choice'
          ? [...(qq.choices || []), ...Array(Math.max(0, 4 - (qq.choices || []).length)).fill('')]
          : [],
      correct_index: qq.correct_index,
      explanation: qq.explanation || '',
    }));
    if (drafts.length === 0) {
      drafts.push(emptyDraft(q.quiz_type));
    }
    setQuestionDrafts(drafts);
    setEditingQuiz(q);
  };

  const emptyDraft = (type: 'choice' | 'essay'): QuestionDraft => ({
    question_text: '',
    choices: type === 'choice' ? ['', '', '', ''] : [],
    correct_index: type === 'choice' ? 0 : null,
    explanation: '',
  });

  const saveQuestions = async () => {
    if (!editingQuiz) return;
    setSavingQuestions(true);
    const payload = {
      questions: questionDrafts.map((d) => {
        if (editingQuiz.quiz_type !== 'choice') {
          return { question_text: d.question_text, choices: [], correct_index: null, explanation: d.explanation };
        }
        // 空欄を除くと番号がずれるので、正答の番号も詰め直す
        const kept = d.choices.map((c, i) => ({ c, i })).filter((x) => x.c.trim() !== '');
        const correct = kept.findIndex((x) => x.i === d.correct_index);
        return {
          question_text: d.question_text,
          choices: kept.map((x) => x.c),
          correct_index: correct >= 0 ? correct : null,
          explanation: d.explanation,
        };
      }),
    };
    const res = await fetch(`/api/admin/quizzes/${editingQuiz.id}/questions`, {
      method: 'PUT',
      headers: await authHeaders(),
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    setSavingQuestions(false);
    if (res.ok) {
      setEditingQuiz(null);
      loadCourseData(courseId!);
    } else {
      alert(json.error || '保存に失敗しました');
    }
  };

  // --- CSVインポート ---
  const downloadTemplate = () => {
    downloadCSV('小テスト_インポート雛形.csv', [
      ['コースID', '配置動画ID', 'テスト名', '設問', '選択肢1', '選択肢2', '選択肢3', '選択肢4', '正答番号', '解説', '採点方式', '回答形式'],
      [courseId ?? 1, videos[0]?.id ?? '', '小テスト1', '例）正しいものは何ですか。', '回答パターンA', '回答パターンB', '回答パターンC', '回答パターンD', 2, '解説文（課題ページに表示）', '回答で通過', '生成'],
      [courseId ?? 1, '', '最終テスト', '例）正しいものは何ですか。', '回答パターンA', '回答パターンB', '回答パターンC', '回答パターンD', 1, '解説文', '提出添削', '生成'],
    ]);
  };

  const handleImportFile = async (file: File) => {
    setImporting(true);
    setImportResult(null);
    try {
      const text = await file.text();
      const res = await fetch('/api/admin/quizzes/import', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({ csv: text }),
      });
      const json = await res.json();
      if (res.ok) {
        const lines = (json.summary || []).map(
          (s: any) => `・${s.title}（設問${s.questions}問）→ ${s.action}`
        );
        setImportResult(`インポート完了（${json.quizCount}件のテスト）\n${lines.join('\n')}`);
        if (courseId) loadCourseData(courseId);
      } else {
        const errs = json.errors ? '\n' + json.errors.join('\n') : '';
        setImportResult(`エラー: ${json.error}${errs}`);
      }
    } catch (e) {
      setImportResult(`インポートに失敗しました: ${String(e)}`);
    }
    setImporting(false);
  };

  // --- 回答状況 ---
  const loadAttempts = useCallback(async (cid: number) => {
    setAttemptsLoading(true);
    setSelectedAttemptIds(new Set());
    try {
      const res = await fetch(`/api/admin/quizzes/attempts?courseId=${cid}`, { headers: await authHeaders() });
      const json = await res.json();
      if (res.ok) setAttempts(json.attempts || []);
      else alert(json.error || '回答状況の取得に失敗しました');
    } catch {
      alert('回答状況の取得に失敗しました');
    }
    setAttemptsLoading(false);
  }, []);

  useEffect(() => {
    if (tab === 'attempts' && courseId) loadAttempts(courseId);
  }, [tab, courseId, loadAttempts]);

  // コースを切り替えたら絞り込みを解除
  useEffect(() => {
    setAttemptUserFilter('');
    setAttemptQuizFilter('');
  }, [courseId]);

  // 絞り込みの選択肢（回答のある受講者・テスト）
  const attemptUsers = Array.from(new Map(attempts.map((a) => [a.user_id, a.user_name])).entries());
  const attemptQuizzes = Array.from(new Map(attempts.map((a) => [a.quiz_id, a.quiz_title])).entries());
  const visibleAttempts = attempts.filter(
    (a) =>
      (!attemptUserFilter || a.user_id === attemptUserFilter) &&
      (!attemptQuizFilter || String(a.quiz_id) === attemptQuizFilter)
  );
  const allVisibleSelected = visibleAttempts.length > 0 && visibleAttempts.every((a) => selectedAttemptIds.has(a.id));

  const toggleAttempt = (id: number) => {
    setSelectedAttemptIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllVisible = () => {
    setSelectedAttemptIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) visibleAttempts.forEach((a) => next.delete(a.id));
      else visibleAttempts.forEach((a) => next.add(a.id));
      return next;
    });
  };

  // --- 回答の削除 ---
  const deleteAttempts = async (ids: number[]) => {
    if (!courseId || ids.length === 0) return;
    const people = new Set(attempts.filter((a) => ids.includes(a.id)).map((a) => a.user_id)).size;
    const ok = confirm(
      [
        `選択した回答 ${ids.length} 件（受講者 ${people} 名）を削除しますか？`,
        '',
        '・削除した回答は元に戻せません（削除の記録はシステムログに残ります）。',
        '・あるテストの回答をすべて削除した受講者は、そのテストを受け直す必要があります（次の動画は再びロックされます）。',
        '・その受講者への添削結果（最終テストの添削・小テストの自動添削）も一緒に削除されます。',
      ].join('\n')
    );
    if (!ok) return;
    setDeletingAttempts(true);
    try {
      const res = await fetch('/api/admin/quizzes/attempts', {
        method: 'DELETE',
        headers: await authHeaders(),
        body: JSON.stringify({ attempt_ids: ids }),
      });
      const json = await res.json();
      if (res.ok) {
        const lines = [`${json.deleted}件の回答を削除しました。`];
        if (json.reset) lines.push(`${json.reset}件（受講者×テスト）が未回答の状態に戻りました。`);
        if (json.deleted_reviews) lines.push(`添削結果 ${json.deleted_reviews}件も削除しました。`);
        alert(lines.join('\n'));
        await loadAttempts(courseId);
      } else {
        alert(json.error || '回答の削除に失敗しました');
      }
    } catch {
      alert('回答の削除に失敗しました');
    }
    setDeletingAttempts(false);
  };

  const exportAttempts = () => {
    const header = ['受講者', '会社', 'テスト名', '種別', '設問', '解答', '挑戦回数', '回答日時'];
    const rows = visibleAttempts.map((a) => [
      a.user_name,
      a.company,
      a.quiz_title,
      a.quiz_type === 'choice' ? '選択式' : '記述式',
      a.question_text,
      a.quiz_type === 'choice' ? a.selected_text : a.answer_text || '',
      a.attempt_no,
      new Date(a.answered_at).toLocaleString('ja-JP'),
    ]);
    downloadCSV(`回答状況_${new Date().toISOString().slice(0, 10)}.csv`, [header, ...rows]);
  };

  return (
    <AuthGuard requiredRoles={['admin']}>
      <MainLayout>
        <div className="max-w-6xl mx-auto px-4 py-6">
          <div className="flex items-center justify-between mb-6">
            <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">小テスト・最終テスト管理</h1>
          </div>

          {/* コース選択 */}
          <div className="mb-4 flex items-center gap-3">
            <label className="text-sm text-gray-600 dark:text-gray-300">コース:</label>
            <select
              className="border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
              value={courseId ?? ''}
              onChange={(e) => setCourseId(Number(e.target.value))}
            >
              {courses.map((c) => (
                <option key={c.id} value={c.id}>{c.title}（ID:{c.id}）</option>
              ))}
            </select>
          </div>

          {/* タブ */}
          <div className="border-b border-gray-200 dark:border-gray-700 mb-6 flex gap-4">
            <button
              className={`pb-2 text-sm font-medium ${tab === 'manage' ? 'border-b-2 border-blue-600 text-blue-600' : 'text-gray-500'}`}
              onClick={() => setTab('manage')}
            >テスト管理</button>
            <button
              className={`pb-2 text-sm font-medium ${tab === 'attempts' ? 'border-b-2 border-blue-600 text-blue-600' : 'text-gray-500'}`}
              onClick={() => setTab('attempts')}
            >回答状況</button>
            <button
              className={`pb-2 text-sm font-medium ${tab === 'instructors' ? 'border-b-2 border-blue-600 text-blue-600' : 'text-gray-500'}`}
              onClick={() => setTab('instructors')}
            >講師</button>
          </div>

          {tab === 'instructors' && (
            <AiInstructorsPanel
              instructors={aiInstructors}
              max={aiInstructorMax}
              onChanged={async () => {
                await loadAiInstructors();
                if (courseId) await loadCourseData(courseId);
              }}
            />
          )}

          {tab === 'manage' && (
            <>
              {/* 通信制モード設定 */}
              {settings && (
                <div className="mb-6 p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={settings.test_required}
                      disabled={savingSettings}
                      onChange={(e) => saveSettings({ test_required: e.target.checked })}
                    />
                    <div>
                      <div className="text-sm font-medium text-gray-900 dark:text-gray-100">
                        このコースで小テスト・最終テストを使う（通信制モード）
                      </div>
                      <div className="text-xs text-gray-500 mt-0.5">
                        ONにすると、受講者に小テストが表示され、未通過なら次の動画が解放されません（サーバーサイドゲート）。
                        OFFのコースは小テストを表示せず、視聴は従来どおり任意順です。
                      </div>
                    </div>
                  </label>

                  <div className="mt-4 grid sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">標準学習時間（分）</label>
                      <input
                        type="number"
                        className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 text-sm"
                        defaultValue={settings.standard_learning_minutes ?? ''}
                        onBlur={(e) => {
                          const v = e.target.value === '' ? null : Number(e.target.value);
                          if (v !== (settings.standard_learning_minutes ?? null)) saveSettings({ standard_learning_minutes: v });
                        }}
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">標準学習期間</label>
                      <input
                        type="text"
                        placeholder="例）約1ヶ月"
                        className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 text-sm"
                        defaultValue={settings.standard_learning_period ?? ''}
                        onBlur={(e) => {
                          const v = e.target.value || null;
                          if (v !== (settings.standard_learning_period ?? null)) saveSettings({ standard_learning_period: v });
                        }}
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-gray-500 mb-1">訓練区分メモ</label>
                      <input
                        type="text"
                        placeholder="例）通信制"
                        className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 text-sm"
                        defaultValue={settings.training_type_note ?? ''}
                        onBlur={(e) => {
                          const v = e.target.value || null;
                          if (v !== (settings.training_type_note ?? null)) saveSettings({ training_type_note: v });
                        }}
                      />
                    </div>
                  </div>
                  <div className="mt-4">
                    <label className="block text-xs text-gray-500 mb-1">添削を担当する講師（小テスト・最終テストを自動で添削し、「講師　名前」の署名で返却します）</label>
                    <select
                      className="w-full sm:w-80 border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 text-sm"
                      value={settings.ai_instructor_id ?? ''}
                      disabled={savingSettings}
                      onChange={(e) => saveSettings({ ai_instructor_id: e.target.value === '' ? null : Number(e.target.value) })}
                    >
                      <option value="">
                        未設定（{aiInstructors[0] ? `講師　${aiInstructors[0].name}` : '講師'}）
                      </option>
                      {aiInstructors.map((i) => (
                        <option key={i.id} value={i.id}>講師　{i.name}{i.title ? `（${i.title}）` : ''}</option>
                      ))}
                    </select>
                    {aiInstructors.length === 0 && (
                      <p className="text-xs text-amber-600 mt-1">講師が未登録です。「講師」タブで登録してください（最大{aiInstructorMax}名）。</p>
                    )}
                  </div>
                  {!settings.test_required && (
                    <p className="text-xs text-amber-600 mt-3">
                      現在このコースは通信制モードOFFです。小テストを作成・公開しても受講者には表示されず、ゲートも働きません。
                    </p>
                  )}
                </div>
              )}

              {/* CSVインポート */}
              <div className="mb-6 p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800/50">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-sm font-medium text-gray-700 dark:text-gray-200">CSV一括インポート</span>
                  <Button variant="outline" size="sm" onClick={downloadTemplate}>
                    <DocumentArrowDownIcon className="w-4 h-4 mr-1" /> 雛形をダウンロード
                  </Button>
                  <label className="inline-flex">
                    <input
                      type="file"
                      accept=".csv"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handleImportFile(f);
                        e.target.value = '';
                      }}
                    />
                    <span className="inline-flex items-center h-9 px-3 text-xs rounded-md border border-gray-300 dark:border-gray-600 cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-700">
                      <ArrowUpTrayIcon className="w-4 h-4 mr-1" /> CSVを選択して取込
                    </span>
                  </label>
                  {importing && <LoadingSpinner size="sm" />}
                </div>
                <p className="text-xs text-gray-500 mt-2">
                  列: コースID, 配置動画ID(動画の数値ID。空欄=コース末), テスト名, 設問, 選択肢1〜4, 正答番号(1始まり), 解説,
                  採点方式(空欄/回答で通過 = 全問に回答すると通過する小テスト。旧表記「即時採点」も可／提出添削 = 提出後に自動で添削して合否を返却),
                  回答形式(空欄/固定 = 選択肢をそのまま表示／生成 = 選択肢を回答パターンとして、受験ごとに回答文を生成)。取込後は「下書き」で作成されます。
                </p>
                {importResult && (
                  <pre className="mt-3 text-xs whitespace-pre-wrap text-gray-700 dark:text-gray-300 bg-white dark:bg-gray-900 p-3 rounded border border-gray-200 dark:border-gray-700">{importResult}</pre>
                )}
              </div>

              <div className="flex justify-end mb-3">
                <Button size="sm" onClick={() => setShowCreate(true)}>
                  <PlusIcon className="w-4 h-4 mr-1" /> 新規テスト作成
                </Button>
              </div>

              {loading ? (
                <div className="py-12 flex justify-center"><LoadingSpinner size="lg" /></div>
              ) : quizzes.length === 0 ? (
                <p className="text-sm text-gray-500 py-8 text-center">このコースにはまだテストがありません。</p>
              ) : (
                <div className="space-y-3">
                  {quizzes.map((q) => (
                    <div key={q.id} className="p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 flex flex-wrap items-center gap-3 justify-between">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-gray-900 dark:text-gray-100">{q.title}</span>
                          <span className={`text-xs px-2 py-0.5 rounded ${q.quiz_type === 'choice' ? 'bg-blue-100 text-blue-700' : 'bg-purple-100 text-purple-700'}`}>
                            {q.quiz_type === 'choice' ? '選択式' : '記述式'}
                          </span>
                          <span className={`text-xs px-2 py-0.5 rounded ${q.grading_mode === 'review' ? 'bg-amber-100 text-amber-700' : 'bg-gray-100 text-gray-600'}`}>
                            {q.grading_mode === 'review' ? '提出→添削' : '回答で通過'}
                          </span>
                          {q.quiz_type === 'choice' && q.answer_style === 'generated' && (
                            <span className="text-xs px-2 py-0.5 rounded bg-rose-100 text-rose-700">回答文生成</span>
                          )}
                          <span className={`text-xs px-2 py-0.5 rounded ${q.status === 'published' ? 'bg-green-100 text-green-700' : 'bg-gray-200 text-gray-600'}`}>
                            {q.status === 'published' ? '公開中' : '下書き'}
                          </span>
                        </div>
                        <div className="text-xs text-gray-500 mt-1">
                          配置: {videoTitle(q.after_video_id)} ／ 設問 {q.question_count} 問
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {q.quiz_type === 'choice' && (
                          <select
                            className="text-xs border border-gray-300 dark:border-gray-600 rounded-md px-2 py-1.5 bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-200"
                            value={q.grading_mode}
                            onChange={(e) => changeGradingMode(q, e.target.value as 'auto' | 'review')}
                            title="採点方式"
                          >
                            <option value="auto">回答で通過（小テスト）</option>
                            <option value="review">提出→添削（最終テスト）</option>
                          </select>
                        )}
                        {q.quiz_type === 'choice' && (
                          <select
                            className="text-xs border border-gray-300 dark:border-gray-600 rounded-md px-2 py-1.5 bg-white dark:bg-gray-900 text-gray-700 dark:text-gray-200"
                            value={q.answer_style}
                            onChange={(e) => changeAnswerStyle(q, e.target.value as 'plain' | 'generated')}
                            title="回答形式"
                          >
                            <option value="plain">選択肢をそのまま表示</option>
                            <option value="generated">回答文を毎回生成</option>
                          </select>
                        )}
                        <Button variant="outline" size="sm" onClick={() => openEditor(q)}>
                          <PencilIcon className="w-4 h-4 mr-1" /> 設問編集
                        </Button>
                        <Button variant={q.status === 'published' ? 'secondary' : 'primary'} size="sm" onClick={() => togglePublish(q)}>
                          {q.status === 'published' ? (<><EyeSlashIcon className="w-4 h-4 mr-1" />非公開</>) : (<><CheckCircleIcon className="w-4 h-4 mr-1" />公開</>)}
                        </Button>
                        <Button variant="destructive" size="sm" onClick={() => deleteQuiz(q)}>
                          <TrashIcon className="w-4 h-4" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {tab === 'attempts' && (
            <div>
              <div className="flex flex-wrap items-center gap-3 mb-3">
                <select
                  className="text-sm border border-gray-300 dark:border-gray-600 rounded-md px-2 py-1.5 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                  value={attemptUserFilter}
                  onChange={(e) => setAttemptUserFilter(e.target.value)}
                  title="受講者で絞り込み"
                >
                  <option value="">すべての受講者</option>
                  {attemptUsers.map(([id, name]) => (
                    <option key={id} value={id}>{name}</option>
                  ))}
                </select>
                <select
                  className="text-sm border border-gray-300 dark:border-gray-600 rounded-md px-2 py-1.5 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100"
                  value={attemptQuizFilter}
                  onChange={(e) => setAttemptQuizFilter(e.target.value)}
                  title="テストで絞り込み"
                >
                  <option value="">すべてのテスト</option>
                  {attemptQuizzes.map(([id, title]) => (
                    <option key={id} value={String(id)}>{title}</option>
                  ))}
                </select>
                <span className="text-xs text-gray-500">{visibleAttempts.length}件</span>
                <div className="ml-auto flex flex-wrap gap-2">
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => deleteAttempts(Array.from(selectedAttemptIds))}
                    disabled={selectedAttemptIds.size === 0}
                    loading={deletingAttempts}
                  >
                    <TrashIcon className="w-4 h-4 mr-1" /> 選択した回答を削除{selectedAttemptIds.size > 0 ? `（${selectedAttemptIds.size}件）` : ''}
                  </Button>
                  <Button variant="outline" size="sm" onClick={exportAttempts} disabled={visibleAttempts.length === 0}>
                    <DocumentArrowDownIcon className="w-4 h-4 mr-1" /> CSVエクスポート
                  </Button>
                </div>
              </div>
              <p className="text-xs text-gray-500 mb-3">
                受講者とテストで絞り込み、左のチェックで選んだ回答を削除できます。あるテストの回答をすべて削除すると、その受講者はテストを受け直せる状態に戻ります。
              </p>
              {attemptsLoading ? (
                <div className="py-12 flex justify-center"><LoadingSpinner size="lg" /></div>
              ) : visibleAttempts.length === 0 ? (
                <p className="text-sm text-gray-500 py-8 text-center">回答記録がありません。</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <thead>
                      <tr className="text-left text-gray-500 border-b border-gray-200 dark:border-gray-700">
                        <th className="py-2 pr-3 w-8">
                          <input
                            type="checkbox"
                            checked={allVisibleSelected}
                            onChange={toggleAllVisible}
                            title="表示中の回答をすべて選択"
                          />
                        </th>
                        <th className="py-2 pr-4">受講者</th>
                        <th className="py-2 pr-4">テスト</th>
                        <th className="py-2 pr-4">設問</th>
                        <th className="py-2 pr-4">解答</th>
                        <th className="py-2 pr-4">挑戦</th>
                        <th className="py-2 pr-4">回答日時</th>
                        <th className="py-2 pr-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {visibleAttempts.map((a) => (
                        <tr key={a.id} className={`border-b border-gray-100 dark:border-gray-800 ${selectedAttemptIds.has(a.id) ? 'bg-red-50 dark:bg-red-900/10' : ''}`}>
                          <td className="py-2 pr-3">
                            <input type="checkbox" checked={selectedAttemptIds.has(a.id)} onChange={() => toggleAttempt(a.id)} />
                          </td>
                          <td className="py-2 pr-4 whitespace-nowrap">{a.user_name}</td>
                          <td className="py-2 pr-4 whitespace-nowrap">{a.quiz_title}</td>
                          <td className="py-2 pr-4 max-w-xs truncate" title={a.question_text}>{a.question_text}</td>
                          <td className="py-2 pr-4 max-w-xs truncate" title={a.quiz_type === 'choice' ? a.selected_text : a.answer_text || ''}>
                            {a.quiz_type === 'choice' ? a.selected_text : a.answer_text}
                          </td>
                          <td className="py-2 pr-4">{a.attempt_no}</td>
                          <td className="py-2 pr-4 whitespace-nowrap">{new Date(a.answered_at).toLocaleString('ja-JP')}</td>
                          <td className="py-2 pr-2">
                            <button
                              type="button"
                              className="text-gray-400 hover:text-red-600 disabled:opacity-40"
                              onClick={() => deleteAttempts([a.id])}
                              disabled={deletingAttempts}
                              title="この回答を削除"
                              aria-label="この回答を削除"
                            >
                              <TrashIcon className="w-4 h-4" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 作成モーダル */}
        {showCreate && (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={() => setShowCreate(false)}>
            <div className="bg-white dark:bg-gray-800 rounded-lg p-6 w-full max-w-md" onClick={(e) => e.stopPropagation()}>
              <h2 className="text-lg font-bold mb-4 text-gray-900 dark:text-gray-100">新規テスト作成</h2>
              <div className="space-y-3">
                <div>
                  <label className="block text-sm text-gray-600 dark:text-gray-300 mb-1">テスト名</label>
                  <input className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
                    value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="小テスト1" />
                </div>
                <div>
                  <label className="block text-sm text-gray-600 dark:text-gray-300 mb-1">種別・採点方式</label>
                  <select
                    className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
                    value={newType === 'essay' ? 'essay' : newGradingMode === 'review' ? 'choice-review' : 'choice-auto'}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === 'essay') { setNewType('essay'); setNewGradingMode('review'); }
                      else { setNewType('choice'); setNewGradingMode(v === 'choice-review' ? 'review' : 'auto'); }
                    }}
                  >
                    <option value="choice-auto">選択式・回答で通過（小テスト）</option>
                    <option value="choice-review">選択式・提出→添削（最終テスト）</option>
                    <option value="essay">記述式・提出→添削（最終テスト）</option>
                  </select>
                  <p className="text-xs text-gray-500 mt-1">
                    「回答で通過」は、すべての問題に回答すると次へ進めます（正解・不正解は表示しません。正答の設定は自動添削と記録に使います）。回答した直後に、担当講師の署名で赤ペン・講評を返却します。
                    「提出→添削」は、提出した直後に自動で赤ペン・コメントを付けて合否を返却し、合格で通過扱いになります。
                  </p>
                </div>
                {newType === 'choice' && (
                  <div>
                    <label className="block text-sm text-gray-600 dark:text-gray-300 mb-1">回答形式</label>
                    <select
                      className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
                      value={newAnswerStyle}
                      onChange={(e) => setNewAnswerStyle(e.target.value as 'plain' | 'generated')}
                    >
                      <option value="plain">選択肢をそのまま表示</option>
                      <option value="generated">回答文を毎回生成（記述回答のような文章で出題）</option>
                    </select>
                    <p className="text-xs text-gray-500 mt-1">
                      「回答文を毎回生成」は、登録した選択肢を回答パターン（要旨）として扱い、受験のたびにAIが言い回しの異なる回答文にして表示します。
                    </p>
                  </div>
                )}
                <div>
                  <label className="block text-sm text-gray-600 dark:text-gray-300 mb-1">配置位置</label>
                  <select className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100"
                    value={newAfterVideo} onChange={(e) => setNewAfterVideo(e.target.value)}>
                    {videos.map((v) => (
                      <option key={v.id} value={v.id}>{v.title} の直後</option>
                    ))}
                    <option value="end">コース末（最終テスト位置）</option>
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-2 mt-6">
                <Button variant="outline" size="sm" onClick={() => setShowCreate(false)}>キャンセル</Button>
                <Button size="sm" onClick={createQuiz} disabled={!newTitle.trim()}>作成</Button>
              </div>
            </div>
          </div>
        )}

        {/* 設問エディタモーダル */}
        {editingQuiz && (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
            <div className="bg-white dark:bg-gray-800 rounded-lg p-6 w-full max-w-2xl max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-lg font-bold text-gray-900 dark:text-gray-100">
                  設問編集：{editingQuiz.title}
                  <span className="ml-2 text-xs text-gray-500">{editingQuiz.quiz_type === 'choice' ? '選択式' : '記述式'}</span>
                </h2>
              </div>
              {editingQuiz.quiz_type === 'choice' && editingQuiz.answer_style === 'generated' && (
                <p className="mb-4 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded p-2">
                  回答文を毎回生成するテストです。選択肢には「回答パターンの要旨」を入力してください（受講者には、これをもとにAIが書き起こした回答文が表示されます）。
                  正答のパターンと、よくある誤りのパターンを用意すると効果的です。
                </p>
              )}

              <div className="space-y-5">
                {questionDrafts.map((d, qi) => (
                  <div key={qi} className="p-3 rounded-lg border border-gray-200 dark:border-gray-700">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-sm font-medium text-gray-700 dark:text-gray-200">設問 {qi + 1}</span>
                      <button className="text-red-500 text-xs hover:underline" onClick={() => setQuestionDrafts(questionDrafts.filter((_, i) => i !== qi))}>削除</button>
                    </div>
                    <textarea className="w-full border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 text-sm"
                      rows={2} placeholder="設問本文"
                      value={d.question_text}
                      onChange={(e) => {
                        const next = [...questionDrafts];
                        next[qi] = { ...d, question_text: e.target.value };
                        setQuestionDrafts(next);
                      }} />

                    {editingQuiz.quiz_type === 'choice' && (
                      <div className="mt-2 space-y-1">
                        {d.choices.map((c, ci) => (
                          <div key={ci} className="flex items-center gap-2">
                            <input type="radio" name={`correct-${qi}`} checked={d.correct_index === ci}
                              onChange={() => {
                                const next = [...questionDrafts];
                                next[qi] = { ...d, correct_index: ci };
                                setQuestionDrafts(next);
                              }} />
                            <input className="flex-1 border border-gray-300 dark:border-gray-600 rounded-md px-2 py-1 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 text-sm"
                              placeholder={editingQuiz.answer_style === 'generated' ? `回答パターン${ci + 1}（要旨）` : `選択肢${ci + 1}`} value={c}
                              onChange={(e) => {
                                const next = [...questionDrafts];
                                const choices = [...d.choices];
                                choices[ci] = e.target.value;
                                next[qi] = { ...d, choices };
                                setQuestionDrafts(next);
                              }} />
                          </div>
                        ))}
                        <div className="flex flex-wrap items-center gap-3">
                          <button
                            type="button"
                            className="text-xs text-blue-600 hover:underline"
                            onClick={() => {
                              const next = [...questionDrafts];
                              next[qi] = { ...d, choices: [...d.choices, ''] };
                              setQuestionDrafts(next);
                            }}
                          >
                            ＋ {editingQuiz.answer_style === 'generated' ? '回答パターン' : '選択肢'}を追加
                          </button>
                          <p className="text-xs text-gray-400">
                            左のラジオボタンで正答を選択（受講者には正誤を表示しません）
                            {editingQuiz.answer_style === 'generated' && d.choices.filter((c) => c.trim()).length > 4
                              ? `。パターンが${d.choices.filter((c) => c.trim()).length}個あるので、受験ごとに正答＋ほか3つを選んで出します`
                              : ''}
                          </p>
                        </div>
                      </div>
                    )}

                    <textarea className="w-full mt-2 border border-gray-300 dark:border-gray-600 rounded-md px-3 py-2 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 text-sm"
                      rows={2} placeholder={editingQuiz.quiz_type === 'choice' ? '解説（回答後、受講者の「課題」ページに表示）' : '採点の参考メモ（任意）'}
                      value={d.explanation}
                      onChange={(e) => {
                        const next = [...questionDrafts];
                        next[qi] = { ...d, explanation: e.target.value };
                        setQuestionDrafts(next);
                      }} />
                  </div>
                ))}
                <Button variant="outline" size="sm" onClick={() => setQuestionDrafts([...questionDrafts, emptyDraft(editingQuiz.quiz_type)])}>
                  <PlusIcon className="w-4 h-4 mr-1" /> 設問を追加
                </Button>
              </div>

              <div className="flex justify-end gap-2 mt-6">
                <Button variant="outline" size="sm" onClick={() => setEditingQuiz(null)}>キャンセル</Button>
                <Button size="sm" onClick={saveQuestions} loading={savingQuestions}>保存</Button>
              </div>
            </div>
          </div>
        )}
      </MainLayout>
    </AuthGuard>
  );
}
