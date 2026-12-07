// 添削で「動画の何分あたりのどの場面を見直せばよいか」を示すための、動画の場面（シーン）の目次。サーバー専用。
//
// データ: videos.scenes（jsonb、migration 20261207_add_video_scenes.sql）
//   [{ "start": 754, "end": 900, "chapter": "章の名前（任意）", "title": "場面の名前", "summary": "要点（任意）" }, ...]
//   start / end は動画の先頭からの秒。台本の章立てと文字起こし（字幕）の時刻から作る（scripts/video-scenes/ 参照）。
//   列が無い DB（migration 未適用）や、場面が未登録の動画では、場面の案内を出さないだけで添削は今までどおり動く。
//
// 添削の AI には場面の一覧を「S1, S2…」の番号つきで渡し、番号だけを選ばせる。
// 時刻や動画名は AI に書かせず、ここで番号から引き直す（ありもしない時刻を書かせないため）。

import type { SupabaseClient } from '@supabase/supabase-js';

export interface VideoScene {
  start: number;
  end?: number | null;
  /** 章の名前（あれば。候補が多すぎるときは章ごとにまとめて AI に渡す） */
  chapter?: string | null;
  title: string;
  summary?: string | null;
}

/** AI に渡す候補の上限。これを超えるとき（最終テストでコース全体を渡すときなど）は章ごとにまとめる */
const MAX_SCENE_CANDIDATES = 150;

/** AI に渡す場面の候補 */
export interface SceneCandidate {
  key: string; // "S1" など
  video_id: number;
  video_title: string;
  start: number;
  end: number | null;
  title: string;
  summary: string | null;
}

/** 添削に保存する「見直す場面」 */
export interface VideoRef {
  video_id: number;
  video_title: string;
  /** 動画の先頭からの秒 */
  start_sec: number;
  end_sec: number | null;
  scene_title: string;
  /** その場面で何を確認するとよいか（AI が書く。40〜80字） */
  note: string | null;
}

/** 秒 → 「12:34」／「1:02:03」 */
export function formatSceneTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** 「12分34秒ごろ」の言い方（受講者向けの文章・PDF 用） */
export function formatSceneTimeJa(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${h > 0 ? `${h}時間` : ''}${m}分${String(ss).padStart(2, '0')}秒`;
}

function parseScenes(raw: unknown): VideoScene[] {
  if (!Array.isArray(raw)) return [];
  const out: VideoScene[] = [];
  for (const r of raw) {
    const start = Number((r as any)?.start);
    const title = String((r as any)?.title ?? '').trim();
    if (!Number.isFinite(start) || start < 0 || !title) continue;
    const endRaw = (r as any)?.end;
    const end = endRaw === null || endRaw === undefined ? null : Number(endRaw);
    const summary = (r as any)?.summary ? String((r as any).summary).trim() : null;
    const chapter = (r as any)?.chapter ? String((r as any).chapter).trim() : null;
    out.push({ start, end: Number.isFinite(end as number) ? (end as number) : null, chapter, title, summary });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * テストの添削で案内できる場面の候補。
 *  - 小テスト（after_video_id あり）… 直前の動画の場面
 *  - 最終テスト（after_video_id なし）… コースのすべての動画の場面
 * 場面が1つも無ければ空配列。
 */
export async function loadSceneCandidates(
  admin: SupabaseClient,
  quiz: { course_id: number; after_video_id?: number | null }
): Promise<SceneCandidate[]> {
  try {
    // select('*')：scenes 列が無い DB でもエラーにしない
    let query = admin.from('videos').select('*').eq('course_id', quiz.course_id).eq('status', 'active');
    if (quiz.after_video_id) query = query.eq('id', quiz.after_video_id);
    const { data: videos, error } = await query.order('order_index', { ascending: true });
    if (error || !videos) return [];

    const perVideo = (videos as any[]).map((v) => ({ v, scenes: parseScenes(v.scenes) }));
    const total = perVideo.reduce((sum, x) => sum + x.scenes.length, 0);
    // 多すぎるときは、章（chapter）ごとに1つの候補にまとめる（章が無い場面はそのまま）
    const grouped = total > MAX_SCENE_CANDIDATES;

    const list: Omit<SceneCandidate, 'key'>[] = [];
    for (const { v, scenes } of perVideo) {
      const base = { video_id: Number(v.id), video_title: String(v.title || '') };
      if (!grouped) {
        for (const s of scenes) {
          list.push({ ...base, start: s.start, end: s.end ?? null, title: s.title, summary: s.summary ?? null });
        }
        continue;
      }
      let cur: { chapter: string; start: number; end: number | null; titles: string[] } | null = null;
      const flush = () => {
        if (!cur) return;
        list.push({
          ...base,
          start: cur.start,
          end: cur.end,
          title: cur.chapter,
          summary: cur.titles.join('／').slice(0, 160),
        });
        cur = null;
      };
      for (const s of scenes) {
        if (!s.chapter) {
          flush();
          list.push({ ...base, start: s.start, end: s.end ?? null, title: s.title, summary: s.summary ?? null });
          continue;
        }
        if (cur && cur.chapter === s.chapter) {
          cur.end = s.end ?? cur.end;
          cur.titles.push(s.title);
        } else {
          flush();
          cur = { chapter: s.chapter, start: s.start, end: s.end ?? null, titles: [s.title] };
        }
      }
      flush();
    }
    return list.map((c, i) => ({ key: `S${i + 1}`, ...c }));
  } catch (e) {
    console.error('[videoScenes] 場面の読み込みに失敗:', e);
    return [];
  }
}

/** AI に渡す場面の一覧（プロンプトに埋め込む文字列） */
export function scenesPromptBlock(candidates: SceneCandidate[]): string {
  if (candidates.length === 0) return '';
  const lines = candidates.map((c) => {
    const range = `${formatSceneTime(c.start)}${c.end ? `〜${formatSceneTime(c.end)}` : '〜'}`;
    return `${c.key}: 動画「${c.video_title}」 ${range} ${c.title}${c.summary ? `（${c.summary}）` : ''}`;
  });
  return lines.join('\n');
}

/** AI が選んだ番号 → 保存用の VideoRef（候補に無い番号は捨てる。最大2件） */
export function resolveSceneRefs(candidates: SceneCandidate[], picked: unknown, max = 2): VideoRef[] {
  if (!Array.isArray(picked) || candidates.length === 0) return [];
  const byKey = new Map(candidates.map((c) => [c.key.toUpperCase(), c]));
  const refs: VideoRef[] = [];
  const seen = new Set<string>();
  for (const p of picked) {
    const key = String((p as any)?.id ?? (p as any)?.key ?? p ?? '')
      .trim()
      .toUpperCase();
    const c = byKey.get(key);
    if (!c || seen.has(key)) continue;
    seen.add(key);
    const note = (p as any)?.note ? String((p as any).note).trim() : null;
    refs.push({
      video_id: c.video_id,
      video_title: c.video_title,
      start_sec: c.start,
      end_sec: c.end,
      scene_title: c.title,
      note: note || null,
    });
    if (refs.length >= max) break;
  }
  return refs;
}

/** 保存済みの video_refs を検証して読み出す（表示・編集の保存で使う） */
export function normalizeVideoRefs(raw: unknown): VideoRef[] | null {
  if (!Array.isArray(raw)) return null;
  const out: VideoRef[] = [];
  for (const r of raw) {
    const video_id = Number((r as any)?.video_id);
    const start_sec = Number((r as any)?.start_sec);
    if (!Number.isFinite(video_id) || !Number.isFinite(start_sec)) continue;
    const end = (r as any)?.end_sec;
    out.push({
      video_id,
      video_title: String((r as any)?.video_title ?? ''),
      start_sec,
      end_sec: end === null || end === undefined || !Number.isFinite(Number(end)) ? null : Number(end),
      scene_title: String((r as any)?.scene_title ?? ''),
      note: (r as any)?.note ? String((r as any).note) : null,
    });
  }
  return out.length > 0 ? out : null;
}
