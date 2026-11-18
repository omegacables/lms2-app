-- 動画を順番に視聴させる（コース設定）
-- ON のコースでは、受講者は前の動画を完了する（video_view_logs.status = 'completed'）まで
-- 次の動画を再生できない。既定は OFF（従来どおり好きな順番で視聴できる）。
-- 判定は src/lib/quiz/gating.ts の computeGateState。
ALTER TABLE public.courses
  ADD COLUMN IF NOT EXISTS sequential_viewing boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.courses.sequential_viewing IS
  '動画を順番に視聴させる。true のとき、前の動画を完了するまで次の動画を再生できない';
