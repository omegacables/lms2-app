'use client';

// 添削の「見直すとよい場面」（動画名・時刻・場面名・確認すること）。
// 時刻をクリックすると、その動画をその時刻から再生する（視聴済みの動画のみ。未視聴なら続きから）。

import Link from 'next/link';
import { PlayCircleIcon } from '@heroicons/react/24/outline';
import type { VideoRef } from '@/lib/quiz/videoScenes';

function timeJa(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${h > 0 ? `${h}時間` : ''}${m}分${String(ss).padStart(2, '0')}秒`;
}

export function VideoRefList({ refs, courseId }: { refs: VideoRef[] | null | undefined; courseId?: number | string | null }) {
  if (!refs || refs.length === 0) return null;
  return (
    <div className="mt-2 rounded border border-sky-200 dark:border-sky-900/60 bg-sky-50 dark:bg-sky-900/10 p-3 text-sm">
      <div className="text-xs font-semibold text-sky-800 dark:text-sky-300 mb-1">動画で見直すとよい場面</div>
      <ul className="space-y-1.5">
        {refs.map((r, i) => {
          const label = `動画「${r.video_title}」 ${timeJa(r.start_sec)}ごろ〜`;
          return (
            <li key={`${r.video_id}-${r.start_sec}-${i}`} className="text-gray-800 dark:text-gray-200">
              <div className="flex flex-wrap items-baseline gap-x-2">
                {courseId ? (
                  <Link
                    href={`/courses/${courseId}/videos/${r.video_id}?t=${Math.floor(r.start_sec)}`}
                    className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-300 hover:underline"
                  >
                    <PlayCircleIcon className="w-4 h-4 shrink-0" />
                    {label}
                  </Link>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <PlayCircleIcon className="w-4 h-4 shrink-0" />
                    {label}
                  </span>
                )}
                {r.scene_title && <span className="text-gray-600 dark:text-gray-400">「{r.scene_title}」の場面</span>}
              </div>
              {r.note && <div className="text-xs text-gray-600 dark:text-gray-400 mt-0.5 pl-5">{r.note}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
