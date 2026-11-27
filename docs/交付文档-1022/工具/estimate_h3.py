import json
import statistics

samples = json.load(open(r"D:\app\comfyui\deliverables\h3_samples.json", encoding="utf-8"))
rows = []
for s in samples:
    if not s.get("frames") or not s.get("width") or not s.get("steps"):
        continue
    rows.append({"file": s["file"], "submit": s["submit"], "done": s["mtime"],
                 "steps": s["steps"], "w": s["width"], "h": s["height"], "frames": s["frames"],
                 "mpx": s["width"] * s["height"] / 1e6, "dur": s["duration_s"] / 60,
                 "refs": s.get("refs") or 0})
rows.sort(key=lambda r: r["submit"])

clean, prev_done = [], None
for r in rows:
    if r["dur"] <= 0 or r["dur"] > 40:
        continue
    if prev_done and r["submit"] < prev_done:
        prev_done = r["done"]
        continue
    clean.append(r)
    prev_done = r["done"]

# grid search: dur = c + k * steps * mpx^1 * frames^p * (1 + 0.03*(refs-1))
best = None
for p in [x / 20 for x in range(12, 33)]:
    for c in [x / 10 for x in range(0, 51)]:
        num = den = 0.0
        for r in clean:
            x = r["steps"] * r["mpx"] * (r["frames"] ** p) * (1 + 0.03 * max(0, r["refs"] - 1))
            num += (r["dur"] - c) * x
            den += x * x
        if den == 0:
            continue
        k = num / den
        sse = sum((c + k * r["steps"] * r["mpx"] * (r["frames"] ** p) * (1 + 0.03 * max(0, r["refs"] - 1)) - r["dur"]) ** 2 for r in clean)
        if best is None or sse < best[0]:
            best = (sse, c, k, p)
sse, c, k, p = best
pred = [c + k * r["steps"] * r["mpx"] * (r["frames"] ** p) * (1 + 0.03 * max(0, r["refs"] - 1)) for r in clean]
err = [abs(pr - r["dur"]) / r["dur"] for pr, r in zip(pred, clean)]
print(f"fit: T_min = {c:.2f} + {k:.6f} * steps * Mpx * frames^{p:.2f} * (1+0.03*(refs-1))")
print(f"n={len(clean)}  median err {statistics.median(err)*100:.0f}%  p90 {sorted(err)[int(len(err)*0.9)]*100:.0f}%")
for r, pr in zip(clean, pred):
    print(f"  {r['file'][:32]:32} actual {r['dur']:5.1f} pred {pr:5.1f}  ({r['frames']}f {r['steps']}st {r['refs']}ref)")

print("\n=== estimated matrix (minutes) ===")
MODES = [("极速", 4), ("均衡", 12), ("标准", 25), ("高清", 32)]
RES = [("480p", 864, 480), ("720p", 1280, 720)]
cases = [(5, 1), (5, 3), (8, 3), (10, 6)]
head = f"{'档位':5}{'分辨率':6}" + "".join(f"{s}秒/{r}张".rjust(10) for s, r in cases)
print(head)
for name, st in MODES:
    for rn, w, h in RES:
        out = []
        for sec, ref in cases:
            t = c + k * st * (w * h / 1e6) * ((sec * 24) ** p) * (1 + 0.03 * (ref - 1))
            out.append(f"{t:10.1f}")
        print(f"{name:5}{rn:6}" + "".join(out))
print(f"\ncold overhead c={c:.1f} min")
