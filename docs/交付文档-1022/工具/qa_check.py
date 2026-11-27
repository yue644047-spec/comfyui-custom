"""关键帧自动抽检：用本地 qwen3-vl:8b 对镜头关键帧问可判定的短问题，取多数答案。

用法：
  python qa_check.py <项目 json 路径> <输出 md 路径> [--repeats 3]
"""
import argparse
import base64
import json
import os
import re
import sys
import time
import urllib.request
from datetime import datetime

OLLAMA = "http://127.0.0.1:11434"
MODEL = "qwen3-vl:8b"
IMAGE_ROOT = r"D:\app\comfyui\input"

QUESTIONS = [
    ("人数", "这张图里有几个人？只回答一个阿拉伯数字。", "count"),
    ("全身入画", "画面里的主要人物是否全身入画（从头到脚都在画面内）？只回答「是」或「否」。", "yesno"),
    ("背景", "画面背景是否有明显的杂物、重影或文字乱码？只回答「干净」或「异常」。", "clean"),
]


def ask(image_b64, prompt, retries=2):
    payload = {
        "model": MODEL,
        "messages": [{"role": "user", "content": prompt, "images": [image_b64]}],
        "stream": False,
        "options": {"temperature": 0, "num_predict": 256},
    }
    last = None
    for attempt in range(retries + 1):
        req = urllib.request.Request(
            OLLAMA + "/api/chat",
            data=json.dumps(payload).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=600) as resp:
                data = json.loads(resp.read().decode())
            return (data.get("message") or {}).get("content", "").strip()
        except Exception as exc:  # 5xx 或超时：退避后重试
            last = exc
            time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"ollama failed: {last}")


def normalize(text, kind):
    if kind == "count":
        m = re.search(r"\d+", text)
        return m.group(0) if m else text[:10]
    if kind == "yesno":
        if "否" in text or "不是" in text:
            return "否"
        if "是" in text:
            return "是"
        return text[:10]
    if "干净" in text:
        return "干净"
    if "异常" in text:
        return "异常"
    return text[:10]


def majority(answers):
    counts = {}
    for a in answers:
        counts[a] = counts.get(a, 0) + 1
    return max(counts.items(), key=lambda kv: kv[1])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("project")
    ap.add_argument("out")
    ap.add_argument("--repeats", type=int, default=3)
    args = ap.parse_args()

    project = json.load(open(args.project, encoding="utf-8"))
    scenes = [s for s in project.get("scenes", []) if s.get("first_frame")]

    rows = []
    for idx, s in enumerate(scenes, 1):
        path = os.path.join(IMAGE_ROOT, s["first_frame"].replace("/", os.sep))
        if not os.path.exists(path):
            print("missing", path, file=sys.stderr)
            continue
        b64 = base64.b64encode(open(path, "rb").read()).decode()
        row = {"id": s.get("id"), "frame": s["first_frame"], "seconds": s.get("seconds")}
        for label, prompt, kind in QUESTIONS:
            answers = [normalize(ask(b64, prompt), kind) for _ in range(args.repeats)]
            value, votes = majority(answers)
            row[label] = {"value": value, "votes": votes, "raw": answers}
        rows.append(row)
        print(f"[{idx}/{len(scenes)}] {row['id']} "
              f"人数={row['人数']['value']}({row['人数']['votes']}/{args.repeats}) "
              f"全身={row['全身入画']['value']} 背景={row['背景']['value']}", flush=True)

    path = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(path), exist_ok=True)

    lines = []
    lines.append(f"# 抽检报告 · {project.get('name')}（{datetime.now():%Y-%m-%d %H:%M}）\n")
    lines.append(f"- 抽检对象：{len(rows)} 个已有关键帧的镜头（项目共 {len(project.get('scenes', []))} 镜）")
    lines.append(f"- 抽检引擎：本地 {MODEL}（每次提问 {args.repeats} 遍取多数，温度 0，单并发）")
    lines.append("- 抽检项：" + "、".join(q[0] for q in QUESTIONS))
    lines.append("")
    lines.append("| 镜号 | 关键帧 | 时长 | 人数 | 全身入画 | 背景 | 结论 |")
    lines.append("| --- | --- | --- | --- | --- | --- | --- |")
    for r in rows:
        flags = []
        if r["人数"]["value"] not in ("0", "1", "2", "3"):
            flags.append("人数待核")
        if r["全身入画"]["value"] == "否":
            flags.append("未全身入画")
        if r["背景"]["value"] == "异常":
            flags.append("背景异常")
        lines.append("| {id} | {frame} | {sec} | {n} | {full} | {bg} | {res} |".format(
            id=r["id"], frame=os.path.basename(r["frame"]), sec=r["seconds"] or "",
            n=r["人数"]["value"], full=r["全身入画"]["value"], bg=r["背景"]["value"],
            res="、".join(flags) if flags else "合格"))
    total = len(rows)
    bad = sum(1 for r in rows if r["背景"]["value"] == "异常" or r["全身入画"]["value"] == "否")
    consensus = sum(1 for r in rows for q in QUESTIONS if r[q[0]]["votes"] == args.repeats)
    lines.append("")
    lines.append(f"合计：{total} 镜抽检，{bad} 镜有可判定问题；"
                 f"{consensus}/{total * len(QUESTIONS)} 个问答达到 {args.repeats}/{args.repeats} 一致。")
    open(path, "w", encoding="utf-8").write("\n".join(lines) + "\n")
    print(f"wrote {path}  rows={total}")


if __name__ == "__main__":
    main()
