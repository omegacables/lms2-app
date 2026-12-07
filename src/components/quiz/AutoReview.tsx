'use client';

// 小テストの自動添削（赤ペン・講評）の表示（受講者のテストページ・課題ページで共通）。
// 署名は「講師　{担当講師の名前}」。

import { RedPenView } from '@/components/quiz/RedPenView';
import type { RedPenSegment } from '@/lib/quiz/redpen';
import type { VideoRef } from '@/lib/quiz/videoScenes';
import { VideoRefList } from '@/components/quiz/VideoRefList';

export interface AutoReviewData {
  status: 'pending' | 'ready' | 'failed';
  comment: string | null;
  question_reviews: {
    question_id: number;
    comment: string | null;
    markup: RedPenSegment[] | null;
    /** 動画で見直すとよい場面 */
    video_refs?: VideoRef[] | null;
  }[];
  generated_at: string | null;
  /** 担当講師の名前 */
  instructor_name?: string | null;
  /** 署名（「講師　名前」） */
  signature?: string;
  confirmed: boolean;
  /** 内容を確認した講師の名前 */
  reviewer_name: string | null;
  confirmed_at: string | null;
}

export const AUTO_REVIEW_LABEL = '添削';
const PAPER_FONT = '"Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", serif';

const signatureOf = (data: AutoReviewData) => data.signature || '講師';

/** テスト全体の自動添削（状態・全体コメント・署名） */
export function AutoReviewSummary({ data }: { data: AutoReviewData }) {
  if (data.status === 'pending') {
    return (
      <div className="p-4 rounded-lg border border-rose-200 bg-rose-50 dark:bg-rose-900/10 text-sm text-rose-800 dark:text-rose-200 flex items-center gap-3">
        <span className="inline-block w-4 h-4 border-2 border-rose-400 border-t-transparent rounded-full animate-spin" />
        講師が添削しています…（1分ほどかかることがあります）
      </div>
    );
  }
  if (data.status === 'failed') {
    return (
      <div className="p-4 rounded-lg border border-gray-200 dark:border-gray-700 text-sm text-gray-600 dark:text-gray-300">
        添削を作成できませんでした。しばらくしてから、もう一度ページを開いてください。
      </div>
    );
  }
  return (
    <div className="p-4 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-[#fffdf7] dark:bg-gray-900 text-sm">
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="font-medium text-rose-700 dark:text-rose-300">{AUTO_REVIEW_LABEL}</span>
        {data.generated_at && <span className="text-xs text-gray-500">{new Date(data.generated_at).toLocaleString('ja-JP')}</span>}
      </div>
      {data.comment && <div className="whitespace-pre-wrap text-gray-800 dark:text-gray-200 mt-1">{data.comment}</div>}
      <AutoReviewSignature data={data} />
    </div>
  );
}

/** 署名（「講師　名前」） */
export function AutoReviewSignature({ data }: { data: AutoReviewData }) {
  return (
    <div className="mt-2 text-right">
      <span className="text-red-600 font-bold" style={{ fontFamily: PAPER_FONT }}>
        {signatureOf(data)}
      </span>
    </div>
  );
}

/** 設問ごとの自動添削（赤ペン＋講評）。赤ペンが無い設問は回答文と講評を表示する */
export function AutoQuestionReview({
  data,
  questionId,
  fallbackText,
  courseId,
}: {
  data: AutoReviewData;
  questionId: number;
  /** 赤ペンが無いときに表示する回答文（不要なら省略） */
  fallbackText?: string | null;
  /** 見直す場面のリンク先に使うコース ID（省略するとリンクにしない） */
  courseId?: number | string | null;
}) {
  if (data.status !== 'ready') return null;
  const r = data.question_reviews.find((x) => x.question_id === questionId);
  if (!r) return null;
  return (
    <div className="mt-3 space-y-2">
      <div className="text-xs font-medium text-rose-700 dark:text-rose-300">{AUTO_REVIEW_LABEL}</div>
      {r.markup && r.markup.length > 0 ? (
        <RedPenView segments={r.markup} reviewerName={signatureOf(data)} reviewedAt={data.generated_at} showSignature={false} />
      ) : fallbackText ? (
        <div className="text-[15px] leading-7 text-gray-800 dark:text-gray-200 bg-gray-50 dark:bg-gray-900 rounded p-3 border border-gray-100 dark:border-gray-700">
          {fallbackText}
        </div>
      ) : null}
      {r.comment && <div className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap">講評：{r.comment}</div>}
      <VideoRefList refs={r.video_refs} courseId={courseId} />
    </div>
  );
}
