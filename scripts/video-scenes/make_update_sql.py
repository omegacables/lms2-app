"""build_scenes.py の結果から、videos.scenes を入れる SQL を作る（DB には書かない。SQL を確認してから流す）。

LMS の動画は、ファイル名の「C1_01」などで最終版の動画と対応させ、長さ（videos.duration）が
場面データの合計と2秒以内で合うものだけを対象にする（作り直して長さが変わった動画に、古い時刻を入れないため）。

--videos には LMS の動画の一覧を JSON で渡す：
  [{"key": "C1_01", "duration": 4349, "ids": [185, 250, ...]}, ...]
  （SQL の例：select substring(regexp_replace(file_url,'^.*/','') from '(C[0-9]_[0-9]{2})') key, duration,
     array_agg(id) ids from videos where status='active' and file_url ~ 'C[0-9]_[0-9]{2}' group by 1,2）

使い方:
  python -I scripts/video-scenes/make_update_sql.py --scenes scenes.json --videos lms_videos.json --out update.sql
"""

import argparse
import json
import sys

TOLERANCE_SEC = 2.0


def sql_literal(text):
    return "'" + text.replace("'", "''") + "'"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenes", required=True)
    ap.add_argument("--videos", required=True)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    scenes = json.load(open(args.scenes, encoding="utf-8"))
    videos = json.load(open(args.videos, encoding="utf-8"))

    lines = ["-- videos.scenes の登録（scripts/video-scenes/make_update_sql.py で作成）", "begin;"]
    report = []
    for v in sorted(videos, key=lambda x: x["key"]):
        key = v["key"]
        s = scenes.get(key)
        if not s:
            report.append(f"{key}: 場面データなし（{len(v['ids'])}本は未登録のまま）")
            continue
        diff = abs(float(s["total"]) - float(v["duration"] or 0))
        if diff > TOLERANCE_SEC:
            report.append(f"{key}: 長さが合わない（場面データ {s['total']}秒／LMS {v['duration']}秒）→ 登録しない")
            continue
        payload = json.dumps(s["scenes"], ensure_ascii=False)
        ids = ",".join(str(int(i)) for i in v["ids"])
        lines.append(f"-- {key}: {len(s['scenes'])}場面・{len(v['ids'])}本（長さの差 {diff:.1f}秒）")
        lines.append(f"update public.videos set scenes = {sql_literal(payload)}::jsonb where id in ({ids});")
        report.append(f"{key}: {len(s['scenes'])}場面 → {len(v['ids'])}本（差 {diff:.1f}秒）")
    lines.append("commit;")
    with open(args.out, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print("\n".join(report), file=sys.stderr)


if __name__ == "__main__":
    main()
