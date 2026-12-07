-- 動画の場面の目次（添削で「動画の何分あたりのどの場面を見直せばよいか」を示すため）
-- 形式: [{ "start": 754.2, "end": 900.0, "chapter": "章の名前", "title": "場面の名前", "summary": "要点" }, ...]
--   start / end は動画の先頭からの秒。scripts/video-scenes/build_scenes.py で台本の制作データ（timeline.json）から作る。
-- 列が無い DB でも添削は動く（場面の案内が出ないだけ）。src/lib/quiz/videoScenes.ts 参照。
alter table public.videos add column if not exists scenes jsonb;

comment on column public.videos.scenes is
  '動画の場面の目次。[{start,end,chapter,title,summary}]（秒）。添削の「見直すとよい場面」に使う';
