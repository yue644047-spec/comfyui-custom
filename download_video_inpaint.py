# -*- coding: utf-8 -*-
"""下载视频修补（VACE 14B）与 SAM3 所需的全部权重到 ComfyUI models。

ModelScope 单源（hf 直连不通）。断点续传 + .part 保护 + 字节数校验，中断后重跑即续传。
    python download_video_inpaint.py
"""
import os, sys, time, urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
MS = "https://modelscope.cn/models/%s/resolve/master/%s"
WAN = "Comfy-Org/Wan_2.1_ComfyUI_repackaged"

FILES = [
    (WAN, "split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors",
     "text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", 6735906897),
    (WAN, "split_files/vae/wan_2.1_vae.safetensors",
     "vae/wan_2.1_vae.safetensors", 253815318),
    (WAN, "split_files/diffusion_models/wan2.1_vace_14B_fp16.safetensors",
     "diffusion_models/wan2.1_vace_14B_fp16.safetensors", 34675323640),
    # SAM3 走 CheckpointLoaderSimple，必须放 checkpoints/；官方模板点名要 Comfy-Org 这份
    ("Comfy-Org/sam3.1", "checkpoints/sam3.1_multiplex_fp16.safetensors",
     "checkpoints/sam3.1_multiplex_fp16.safetensors", 1745546848),
]
CHUNK = 4 * 1024 * 1024


def fetch(repo, path, dst, size, tries=20):
    """下到字节数完全对上为止。断线／被截断就重连续传，不能下了一半就跳到下一个文件。"""
    part = dst + ".part"
    name = os.path.basename(dst)
    if os.path.isfile(dst) and os.path.getsize(dst) == size:
        print("[跳过] %s 已完成" % name, flush=True)
        return True
    for attempt in range(1, tries + 1):
        got = os.path.getsize(part) if os.path.isfile(part) else 0
        if got > size:
            os.remove(part); got = 0
        if got == size:
            break
        headers = {"User-Agent": "Mozilla/5.0"}
        if got:
            headers["Range"] = "bytes=%d-" % got
            print("[续传%d] %s 从 %6.2f/%6.2f GB" % (attempt, name, got / 2**30, size / 2**30), flush=True)
        else:
            print("[开始%d] %s 共 %6.2f GB" % (attempt, name, size / 2**30), flush=True)
        req = urllib.request.Request(MS % (repo, path), headers=headers)
        t0, last = time.time(), time.time()
        try:
            with urllib.request.urlopen(req, timeout=180) as r, open(part, "ab" if got else "wb") as f:
                while True:
                    buf = r.read(CHUNK)
                    if not buf:
                        break
                    f.write(buf)
                    if time.time() - last >= 20:
                        done = os.path.getsize(part)
                        sp = (done - got) / 1048576.0 / max(time.time() - t0, 0.1)
                        print("  %-44s %6.2f/%6.2f GB  %5.2f MB/s" % (name, done / 2**30, size / 2**30, sp), flush=True)
                        last = time.time()
        except Exception as e:
            print("[断线] %s 第 %d 次: %s" % (name, attempt, str(e)[:90]), flush=True)
            time.sleep(5)
            continue
        cur = os.path.getsize(part) if os.path.isfile(part) else 0
        if cur == size:
            break
        print("[未下完] %s 只到 %6.2f/%6.2f GB，重连续传" % (name, cur / 2**30, size / 2**30), flush=True)
        time.sleep(5)
    cur = os.path.getsize(part) if os.path.isfile(part) else 0
    if cur != size:
        print("[放弃] %s 重试 %d 次仍只到 %d/%d 字节" % (name, tries, cur, size), flush=True)
        return False
    os.replace(part, dst)
    print("[完成] %s" % name, flush=True)
    return True


ok = True
for repo, path, rel, size in FILES:
    dst = os.path.join(ROOT, "models", rel.replace("/", os.sep))
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    try:
        ok = fetch(repo, path, dst, size) and ok
    except Exception as e:
        print("[失败] %s : %s" % (rel, e), flush=True)
        ok = False
print("全部完成" if ok else "有未完成项，重跑本脚本可续传", flush=True)
