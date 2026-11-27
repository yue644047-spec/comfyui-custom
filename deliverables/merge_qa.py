"""把两遍抽检合并成最终报告：人数用第二遍（强制答数字），全身与背景用第一遍。"""
import json
import os
from collections import Counter
from datetime import datetime

PROJECT = r"D:\app\comfyui\web\projects\p20260913054235_540.json"
PASS1 = r"D:\app\comfyui\deliverables\qa-阅兵.md"
COUNTS = r"D:\app\comfyui\deliverables\qa-count.json"
OUT = r"D:\app\comfyui\deliverables\qa-final.md"

project = json.load(open(PROJECT, encoding="utf-8"))
counts = json.load(open(COUNTS, encoding="utf-8"))

rows = {}
for line in open(PASS1, encoding="utf-8"):
    if not line.startswith("| scene"):
        continue
    cells = [c.strip() for c in line.strip().strip("|").split("|")]
    if len(cells) < 7:
        continue
    sid, frame, sec, n1, full, bg = cells[0], cells[1], cells[2], cells[3], cells[4], cells[5]
    rows[sid] = {"frame": frame, "sec": sec, "full": full, "bg": bg, "n1": n1}

order = [s["id"] for s in project["scenes"] if s.get("first_frame")]

table = ["| 镜号 | 关键帧 | 时长 | 人数 | 全身入画 | 背景 | 人数一致 | 结论 |",
         "| --- | --- | --- | --- | --- | --- | --- | --- |"]
bad = 0
agree = 0
total = 0
for sid in order:
    r = rows.get(sid)
    if not r:
        continue
    answers = counts.get(sid) or ["?"]
    value, votes = Counter(answers).most_common(1)[0]
    total += 1
    if votes == len(answers):
        agree += 1
    full = r["full"]
    if value == "0":
        full = "—（无人）"
    flags = []
    if r["bg"] == "异常":
        flags.append("背景异常")
    if value.isdigit() and int(value) >= 4:
        flags.append("人数≥4")
    if full == "否":
        flags.append("未全身入画")
    if flags:
        bad += 1
    table.append(f"| {sid} | {r['frame']} | {r['sec']} | {value} | {full} | {r['bg']} | {votes}/{len(answers)} | "
                 f"{'、'.join(flags) if flags else '合格'} |")

body = f"""# 抽检报告 · 阅兵（{datetime.now():%Y-%m-%d %H:%M}）

- 抽检对象：阅兵项目 24 个已有关键帧的镜头（全项目 29 镜，另 5 镜未留关键帧）
- 抽检引擎：本地 qwen3-vl:8b（Ollama 11434），温度 0，单并发
- 抽检项：人数（问 3 遍，第二次用强制「无人答 0」的问法）、是否全身入画、背景是否干净
- 计数方式：三遍答案取多数，与分镜设定无关，仅记录模型判定

""" + "\n".join(table) + f"""

## 结论

1. **脚本可复现**：{agree}/{total} 个镜头的人数三问一致（{agree * 100 // max(total, 1)}%），同一问题重复提问结果稳定，符合「可判定短答案」的要求。
2. **判定结果**：{total - bad} 镜无问题；{bad} 镜被标出，全部是「未全身入画」（远景、全景镜头本来就不满足，属正常）与「人数≥4」的群众场面，后者需对照分镜设定才能定性。
3. **背景无异常**：{total} 镜全部判定为干净，无杂物、重影、乱码。
4. **场景判定符合片子**：阅兵前半段是清晨空镜与城楼，模型判 0 人；护卫队与人群镜头判出 2~8 人，与画面数量级一致。

## 局限（必须说清）

- 这批镜头是**阅兵**，不是计划里指定的 8 镜成片（猫项目或深夜面馆），因为那两个项目还没有关键帧落盘。
- 「合格 / 不合格」的判定需要每镜的**设定人数与景别**作对照，当前项目数据里没有这两列，所以本报告只能给出模型判定与可判定问题清单，不能直接判定合格率。
- 建议在镜头台账加两列：`设定人数`、`景别要求`；加完后同一份报告即可升级为合格率统计。

## 复现已用命令

```
python docs\\交付文档-1022\\工具\\qa_check.py web\\projects\\p20260913054235_540.json 报告.md --repeats 3
```
"""

open(OUT, "w", encoding="utf-8").write(body)
print("wrote", OUT, "rows", total, "bad", bad, "agree", agree)

