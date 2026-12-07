"""動画の場面の目次（videos.scenes）を、igo-video（Remotion）の timeline.json から作る。

添削で「動画の何分あたりのどの場面を見直せばよいか」を示すためのデータ（src/lib/quiz/videoScenes.ts）。

時刻の出し方:
  LMS に載せている1本の動画（例 C1_01_販売促進のための文書業務のAI活用.mp4）は、章ごとの MP4（C1-01-01〜08）をつないだもの。
  各章の MP4 は「頭（1章目はオープニング10秒、2章目からは章の扉3秒）＋本編」で、本編の中の場面の秒は timeline.json にある
  （igo-video/src/Lecture.tsx：本編は headSeconds だけ後ろにずらす）。
  よって、動画の先頭からの秒 = それより前の章の長さの合計 + その章の頭の秒 + timeline の scene.start
  章の長さは、out/final/<ID>_list.txt があればそこに書かれた章の MP4 の実際の長さ（ffprobe）、
  無ければ「頭の秒 + timeline.duration」で計算する（実測との差は1章あたり0.03秒ほど）。

出力（JSON）: { "C1_01": { "total": 4349.0, "source": "list|timeline", "scenes": [{start,end,chapter,title,summary}, ...] }, ... }
  start / end は秒（小数1桁）。title は台本の場面の見出し、summary は画面に出すテロップ（要点）をつないだもの。

使い方（読み取りだけ。DB には書かない）:
  python -I scripts/video-scenes/build_scenes.py --igo "C:/Users/Lotus/Renaxis/Engineer/App/igo-video" --out scenes.json
DB への登録は apply_scenes.ts（LMS の動画の長さと合計が合うものだけ登録する）。
"""

import argparse
import json
import os
import re
import subprocess
import sys

TITLE_SECONDS = 10  # igo-video/src/types.ts
CHAPTER_SECONDS = 3


def ffprobe_duration(path):
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path],
            capture_output=True,
            text=True,
            timeout=60,
        ).stdout.strip()
        return float(out) if out else None
    except Exception:
        return None


def short(text, n):
    text = re.sub(r"\s+", " ", text or "").strip()
    return text if len(text) <= n else text[: n - 1] + "…"


def scene_title(raw, chapter_title):
    """台本の見出し「講義（選び方）」「録画R17（調べものをさせる）」→ 受講者に見せる名前「選び方」「調べものをさせる」"""
    raw = (raw or "").strip()
    m = re.fullmatch(r"(.{1,12}?)（(.+)）", raw)
    if m:
        return m.group(2).strip()
    if raw == "章のまとめ" and chapter_title:
        return f"{chapter_title}のまとめ"
    return raw


def build_one(igo, key):
    """key は 'c1-01' の形。章ごとの timeline.json をつないで場面の一覧を返す"""
    videos_dir = os.path.join(igo, "src", "videos")
    chapters = sorted(d for d in os.listdir(videos_dir) if re.fullmatch(re.escape(key) + r"-\d\d", d))
    if not chapters:
        return None

    # 章の MP4（あれば）：最終版をつないだときの一覧
    list_path = os.path.join(igo, "out", "final", key.upper() + "_list.txt")
    mp4_by_chapter = {}
    source = "timeline"
    if os.path.exists(list_path):
        source = "list"
        for line in open(list_path, encoding="utf-8").read().splitlines():
            m = re.match(r"file '(.*)'", line.strip())
            if not m:
                continue
            p = m.group(1)
            cm = re.search(r"(C\d-\d\d-\d\d)", os.path.basename(p))
            if cm:
                mp4_by_chapter[cm.group(1).lower()] = p
        # 一覧に載っている章だけを使う（作り直して使わなくなった章を除く）
        chapters = [c for c in chapters if c in mp4_by_chapter]

    scenes = []
    offset = 0.0
    for ch in chapters:
        tl_path = os.path.join(videos_dir, ch, "timeline.json")
        if not os.path.exists(tl_path):
            return None
        tl = json.load(open(tl_path, encoding="utf-8"))
        head_calc = TITLE_SECONDS if tl.get("opening") else CHAPTER_SECONDS
        body = float(tl.get("duration") or 0)
        length = head_calc + body
        head = head_calc
        if ch in mp4_by_chapter:
            d = ffprobe_duration(mp4_by_chapter[ch])
            if d:
                length = d
                head = max(0.0, d - body)  # 頭は MP4 の長さ − 本編
        chapter_title = tl.get("chapterTitle") or ""
        for s in tl.get("scenes", []):
            # テロップ（画面に出す要点）。「なし」は台本の書き方で、テロップが無いという意味
            telops = [t for t in (s.get("telops") or []) if isinstance(t, str) and t.strip() and t.strip() != "なし"]
            summary = " / ".join(telops)
            if not summary:
                sentences = s.get("sentences") or []
                summary = sentences[0].get("display", "") if sentences else ""
            scenes.append(
                {
                    "start": round(offset + head + float(s["start"]), 1),
                    "end": round(offset + head + float(s["end"]), 1),
                    "chapter": chapter_title,
                    "title": scene_title(s.get("title", ""), chapter_title),
                    "summary": short(summary, 120),
                }
            )
        offset += length
    return {"total": round(offset, 1), "source": source, "chapters": len(chapters), "scenes": scenes}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--igo", required=True, help="igo-video のフォルダ")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    videos_dir = os.path.join(args.igo, "src", "videos")
    keys = sorted({m.group(1) for d in os.listdir(videos_dir) if (m := re.fullmatch(r"(c\d-\d\d)-\d\d", d))})
    result = {}
    for k in keys:
        r = build_one(args.igo, k)
        if r:
            result[k.upper().replace("-", "_")] = r
            print(f"{k.upper()}: {r['chapters']}章 {len(r['scenes'])}場面 合計 {r['total']}秒（{r['source']}）", file=sys.stderr)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
