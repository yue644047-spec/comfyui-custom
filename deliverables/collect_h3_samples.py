import glob
import json
import os
import re
from datetime import datetime, timedelta

VIDEO_DIR = r"D:\app\comfyui\output\video"
OUT = r"D:\app\comfyui\deliverables\h3_samples.json"
NAME_TS = re.compile(r"_(\d{6})_\d+_\.mp4$")


def embedded_prompt(path):
    b = open(path, "rb").read()
    i = b.find(b'{"1": {"class_type"')
    if i < 0:
        i = b.find(b'{"1": {')
    if i < 0:
        return None
    depth, end = 0, None
    for j in range(i, len(b)):
        c = b[j:j + 1]
        if c == b"{":
            depth += 1
        elif c == b"}":
            depth -= 1
            if depth == 0:
                end = j + 1
                break
    if end is None:
        return None
    try:
        return json.loads(b[i:end].decode("utf-8"))
    except Exception:
        return None


def describe(prompt):
    info = {"unet": None, "steps": None, "width": None, "height": None,
            "frames": None, "fps": None, "refs": 0}
    for node in prompt.values():
        ct = node.get("class_type", "")
        ins = node.get("inputs", {})
        if ct == "UNETLoader":
            info["unet"] = ins.get("unet_name")
        elif ct == "BasicScheduler":
            info["steps"] = ins.get("steps")
        elif ct == "MiniMaxH3ImageToVideo":
            info["width"], info["height"] = ins.get("width"), ins.get("height")
            info["frames"] = ins.get("length")
            for k in ("first_frame", "last_frame"):
                if k in ins:
                    info["refs"] += 1
        elif ct == "MiniMaxH3ReferenceToVideo":
            for k, v in ins.items():
                if k == "width":
                    info["width"] = v
                elif k == "height":
                    info["height"] = v
                elif k == "length":
                    info["frames"] = v
                elif isinstance(v, list) and k not in ("clip", "vae"):
                    info["refs"] += 1
        elif ct == "LoadImage":
            info["refs"] += 1
        elif ct == "CreateVideo":
            info["fps"] = ins.get("fps")
    return info


clips = []
for f in glob.glob(os.path.join(VIDEO_DIR, "**", "*.mp4"), recursive=True):
    base = os.path.basename(f)
    m = NAME_TS.search(base)
    if not m:
        continue
    hh, mm, ss = int(m.group(1)[:2]), int(m.group(1)[2:4]), int(m.group(1)[4:6])
    mt = datetime.fromtimestamp(os.path.getmtime(f))
    start = mt.replace(hour=hh, minute=mm, second=ss, microsecond=0)
    if start > mt:
        start -= timedelta(days=1)
    dur = (mt - start).total_seconds()
    p = embedded_prompt(f)
    if not p:
        continue
    d = describe(p)
    if not d["unet"] or d["unet"] is None:
        continue
    d.update({"file": base, "mtime": mt.isoformat(), "submit": start.isoformat(),
              "duration_s": round(dur, 1), "megapixels": round((d["width"] or 0) * (d["height"] or 0) / 1e6, 3)})
    if d["frames"] and d["fps"]:
        d["video_seconds"] = round(d["frames"] / d["fps"], 2)
    clips.append(d)

clips.sort(key=lambda c: c["mtime"])
json.dump(clips, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)

print(f"{'file':30} {'steps':>5} {'WxH':>9} {'frm':>4} {'sec':>5} {'Mpx':>5} {'dur_min':>7}")
for c in clips:
    print(f"{c['file'][:30]:30} {str(c['steps']):>5} {str(c['width'])+'x'+str(c['height']):>9} "
          f"{str(c['frames']):>4} {str(c.get('video_seconds')):>5} {c['megapixels']:>5} {c['duration_s']/60:7.1f}")
print("count", len(clips))
