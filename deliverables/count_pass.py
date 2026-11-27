"""第二遍：只问人数，强制回答阿拉伯数字（没有人物答 0），结果存 JSON 供合并。"""
import base64
import json
import os
import re
import sys
import time
import urllib.request

OLLAMA = "http://127.0.0.1:11434"
MODEL = "qwen3-vl:8b"
IMAGE_ROOT = r"D:\app\comfyui\input"
PROMPT = "画面里有几个人？没有人就回答 0。只回答一个阿拉伯数字，不要解释。"


def ask(b64, retries=2):
    payload = {"model": MODEL,
               "messages": [{"role": "user", "content": PROMPT, "images": [b64]}],
               "stream": False,
               "options": {"temperature": 0, "num_predict": 256}}
    for attempt in range(retries + 1):
        req = urllib.request.Request(OLLAMA + "/api/chat", data=json.dumps(payload).encode(),
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=600) as resp:
                data = json.loads(resp.read().decode())
            return (data.get("message") or {}).get("content", "").strip()
        except Exception:
            time.sleep(3 * (attempt + 1))
    return ""


def norm(text):
    if not text:
        return "0"
    m = re.search(r"\d+", text)
    if m:
        return m.group(0)
    if any(k in text for k in ("没有", "无人", "空", "看不清", "未出现")):
        return "0"
    return text[:10]


project = json.load(open(sys.argv[1], encoding="utf-8"))
out_path = sys.argv[2]
result = {}
scenes = [s for s in project["scenes"] if s.get("first_frame")]
for i, s in enumerate(scenes, 1):
    p = os.path.join(IMAGE_ROOT, s["first_frame"].replace("/", os.sep))
    if not os.path.exists(p):
        continue
    b64 = base64.b64encode(open(p, "rb").read()).decode()
    answers = [norm(ask(b64)) for _ in range(3)]
    result[s["id"]] = answers
    print(f"[{i}/{len(scenes)}] {s['id']} {answers}", flush=True)
json.dump(result, open(out_path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print("wrote", out_path)
