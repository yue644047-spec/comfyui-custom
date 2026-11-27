# -*- coding: utf-8 -*-
"""流程搭建台：把本机跑得通的流程封装成可拖拽的模块，并把一句白话装配成同一份模块图。

一个「模块」= 一段验证过的 ComfyUI 子图 + 一张参数表。装配器只做三件事：
按拓扑序摆节点、把上游的图接到下游、把参数塞进对应 widget。

端口只有 IMAGE / VIDEO：没学过 ComfyUI 的人不需要理解 LATENT / CONDITIONING / CLIP，
每个模块自己加载它要的权重，模块之间只搬图，装配器不用猜上游是谁。

两个入口共用这一份代码：
  · 画布拖拽        —— 前端把 modules/links 提交给 compile_graph
  · 一句白话文      —— parse_text 直接产出同样的 modules/links（纯词典，不调任何模型）

模块清单只放本机真跑得起来的：SDXL(RealVisXL) / Qwen-Image 2.1 / MiniMax H3。
放大模型目录是空的、BiRefNet 权重是占位文件，所以不放「超分」「抠图」模块。
"""

import re

SD_CKPT = "RealVisXL_V5.0_fp16.safetensors"
SD_VAE = "RealVisXL_V5.0_vae.safetensors"
SD_NEGATIVE = ("text, watermark, logo, signature, deformed, distorted, disfigured, extra limbs, "
               "extra fingers, bad hands, bad anatomy, blurry, low quality, jpeg artifacts, "
               "cartoon, anime, painting, illustration, oversaturated, plastic skin")

QWEN21_UNET = "qwen_image_2.1_int8_convrot.safetensors"
QWEN21_CLIP = "qwen3vl_8b_int8_convrot.safetensors"
QWEN21_VAE = "qwen_image_2.1_vae_bf16.safetensors"
QWEN21_RESOLUTION = 1024   # 改图只吃一张参考图，用 1024 档；导播台关键帧那边给 7 张，才降到 512

H3_UNET = "minimax_h3_fl2va_pruned_int8_convrot.safetensors"
H3_CLIP = "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"
H3_VAE_VIDEO = "minimax_h3_video_vae_fp16.safetensors"
H3_VAE_AUDIO = "minimax_h3_audio_vae_fp32.safetensors"
H3_LORA = "minimax_h3_turbo_4step_ema_ckpt850.safetensors"

# 档位：步数与是否带 4 步加速 LoRA（与导播台 MODES 一致，别各写一套）
MODES = {"极速": {"steps": 4, "turbo": True}, "均衡": {"steps": 12, "turbo": False},
         "标准": {"steps": 25, "turbo": False}, "高清": {"steps": 32, "turbo": False}}

H3_AREA_CAP = 768 * 1344
H3_AVOID = ("杜绝游戏CG感、杜绝动作僵硬、杜绝镜头漂移、杜绝塑料皮肤；"
            "避免出现：字幕、水印、画面模糊、画面闪烁、变形，以及人物三只手、多余肢体、畸形手部、畸形面部等解剖错误。")


def seconds_to_length(sec):
    """时长(秒) -> 帧数。H3 的 24fps 时间轴要求帧数 % 17 == 5（与导播台同一套算法）。"""
    frames = max(5, round(float(sec) * 24))
    while frames % 17 != 5:
        frames += 1
    return frames


# ---- 画幅 ----
SD_SIZES = {"横屏 16:9": (1344, 768), "竖屏 9:16": (768, 1344), "方图 1:1": (1024, 1024), "宽屏 21:9": (1536, 640)}
H3_SIZES = {"横屏 480p": (864, 480), "横屏 720p": (1280, 720), "竖屏 480p": (480, 864), "方图": (768, 768)}
CUSTOM = "自定义"


def _size_field(table, default):
    return {"key": "size", "label": "画幅", "kind": "select",
            "options": list(table) + [CUSTOM], "default": default}


def _wh_field(key, label, default):
    return {"key": key, "label": label, "kind": "int", "default": default, "min": 16, "max": 16384, "step": 16}


# ---- 模块库 ----
# fields 里的 kind：text / area(多行) / int / float / select / bool / seed / image
MODULES = [
    {
        "type": "image", "name": "图片输入", "cat": "输入", "icon": "solar:gallery-bold",
        "desc": "选一张已经放进 ComfyUI input/ 的图",
        "in": [], "out": [{"key": "image", "type": "IMAGE"}],
        "fields": [{"key": "file", "label": "选图", "kind": "image", "default": ""}],
    },
    {
        "type": "t2i", "name": "文生图", "cat": "生成", "icon": "solar:gallery-plus-bold",
        "desc": "一句话出一张图（SDXL / RealVisXL）",
        "in": [], "out": [{"key": "image", "type": "IMAGE"}],
        "fields": [
            {"key": "prompt", "label": "画面描述", "kind": "area", "default": "", "hint": "中文即可，会按内置词典转成英文"},
            {"key": "negative", "label": "不要出现", "kind": "area", "default": SD_NEGATIVE},
            _size_field(SD_SIZES, "横屏 16:9"),
            _wh_field("width", "宽", 1344), _wh_field("height", "高", 768),
            {"key": "steps", "label": "步数", "kind": "int", "default": 28, "min": 1, "max": 200},
            {"key": "cfg", "label": "CFG", "kind": "float", "default": 4.5, "min": 0.0, "max": 30.0, "step": 0.5},
            {"key": "seed", "label": "种子", "kind": "seed", "default": -1, "hint": "-1 = 每次随机"},
            {"key": "count", "label": "出几张", "kind": "int", "default": 1, "min": 1, "max": 16},
        ],
    },
    {
        "type": "edit", "name": "改图", "cat": "生成", "icon": "solar:magic-stick-3-bold",
        "desc": "按一句话改一张图，脸和背景尽量不动（Qwen-Image 2.1）",
        "in": [{"key": "image", "type": "IMAGE", "label": "原图"}],
        "out": [{"key": "image", "type": "IMAGE"}],
        "fields": [
            {"key": "prompt", "label": "改什么", "kind": "area", "default": "",
             "hint": "例：把外套换成红色；只改这里，人脸和背景不变"},
            {"key": "steps", "label": "步数", "kind": "int", "default": 20, "min": 1, "max": 100},
            {"key": "seed", "label": "种子", "kind": "seed", "default": -1},
        ],
    },
    {
        "type": "i2v", "name": "图生视频", "cat": "视频", "icon": "solar:video-frame-play-horizontal-bold",
        "desc": "拿一张图当首帧，动起来（MiniMax H3，自带声音）",
        "in": [{"key": "image", "type": "IMAGE", "label": "首帧", "optional": True}],
        "out": [{"key": "video", "type": "VIDEO"}],
        "fields": [
            {"key": "prompt", "label": "怎么动", "kind": "area", "default": "",
             "hint": "例：镜头缓慢推近，人物转头看向镜头。中文直接写"},
            {"key": "seconds", "label": "时长(秒)", "kind": "float", "default": 5, "min": 1, "max": 15, "step": 1},
            {"key": "mode", "label": "档位", "kind": "select", "options": list(MODES), "default": "均衡",
             "hint": "极速=4步带加速LoRA，最快"},
            _size_field(H3_SIZES, "横屏 480p"),
            _wh_field("width", "宽", 864), _wh_field("height", "高", 480),
            {"key": "audio", "label": "要声音", "kind": "bool", "default": True},
            {"key": "seed", "label": "种子", "kind": "seed", "default": -1},
        ],
    },
    {
        "type": "t2v", "name": "文生视频", "cat": "视频", "icon": "solar:clapperboard-play-bold",
        "desc": "不用图，直接写一段话出视频（MiniMax H3，自带声音）",
        "in": [], "out": [{"key": "video", "type": "VIDEO"}],
        "fields": [
            {"key": "prompt", "label": "画面与动作", "kind": "area", "default": ""},
            {"key": "seconds", "label": "时长(秒)", "kind": "float", "default": 5, "min": 1, "max": 15, "step": 1},
            {"key": "mode", "label": "档位", "kind": "select", "options": list(MODES), "default": "均衡"},
            _size_field(H3_SIZES, "横屏 480p"),
            _wh_field("width", "宽", 864), _wh_field("height", "高", 480),
            {"key": "audio", "label": "要声音", "kind": "bool", "default": True},
            {"key": "seed", "label": "种子", "kind": "seed", "default": -1},
        ],
    },
    {
        "type": "upscale", "name": "放大", "cat": "处理", "icon": "solar:maximize-square-2-bold",
        "desc": "潜空间放大后再低去噪重采样，比直接拉伸清楚（SDXL）",
        "in": [{"key": "image", "type": "IMAGE", "label": "图片"}],
        "out": [{"key": "image", "type": "IMAGE"}],
        "fields": [
            {"key": "scale", "label": "放大倍数", "kind": "float", "default": 1.5, "min": 1.0, "max": 4.0, "step": 0.1},
            {"key": "denoise", "label": "重绘强度", "kind": "float", "default": 0.45, "min": 0.0, "max": 1.0, "step": 0.05,
             "hint": "越大越清晰也越容易改变原图"},
            {"key": "steps", "label": "步数", "kind": "int", "default": 20, "min": 1, "max": 100},
            {"key": "seed", "label": "种子", "kind": "seed", "default": -1},
        ],
    },
    {
        "type": "out_image", "name": "保存图片", "cat": "输出", "icon": "solar:download-square-bold",
        "desc": "把图片落到 output/",
        "in": [{"key": "image", "type": "IMAGE", "label": "图片"}],
        "out": [],
        "fields": [{"key": "prefix", "label": "文件名前缀", "kind": "text", "default": "builder/image"}],
    },
    {
        "type": "out_video", "name": "保存视频", "cat": "输出", "icon": "solar:download-square-bold",
        "desc": "把视频落到 output/video/",
        "in": [{"key": "video", "type": "VIDEO", "label": "视频"}],
        "out": [],
        "fields": [{"key": "prefix", "label": "文件名前缀", "kind": "text", "default": "builder/video"}],
    },
    {
        "type": "i2i", "name": "图生图", "cat": "生成", "icon": "solar:gallery-favourite-bold",
        "desc": "照着原图重画，画风/细节变、构图基本不变（SDXL）",
        "in": [{"key": "image", "type": "IMAGE", "label": "原图"}],
        "out": [{"key": "image", "type": "IMAGE"}],
        "fields": [
            {"key": "prompt", "label": "画面描述", "kind": "area", "default": "",
             "hint": "例：换成水墨画风；写清楚想保留什么"},
            {"key": "negative", "label": "不要出现", "kind": "area", "default": SD_NEGATIVE},
            {"key": "denoise", "label": "改动幅度", "kind": "float", "default": 0.55, "min": 0.05, "max": 1.0, "step": 0.05,
             "hint": "0.3 只改细节，0.8 几乎重画"},
            {"key": "steps", "label": "步数", "kind": "int", "default": 28, "min": 1, "max": 200},
            {"key": "cfg", "label": "CFG", "kind": "float", "default": 4.5, "min": 0.0, "max": 30.0, "step": 0.5},
            {"key": "seed", "label": "种子", "kind": "seed", "default": -1},
        ],
    },
    {
        "type": "flf2v", "name": "首尾帧生视频", "cat": "视频", "icon": "solar:video-frame-replace-bold",
        "desc": "给首帧和尾帧，中间的运动交给 H3 补（做转场、做连贯动作）",
        "in": [{"key": "first", "type": "IMAGE", "label": "首帧"},
               {"key": "last", "type": "IMAGE", "label": "尾帧"}],
        "out": [{"key": "video", "type": "VIDEO"}],
        "fields": [
            {"key": "prompt", "label": "怎么动", "kind": "area", "default": "无缝衔接：从首帧平滑运动到尾帧，动作连贯自然，主体不变形，无跳变。",
             "hint": "中文直接写"},
            {"key": "seconds", "label": "时长(秒)", "kind": "float", "default": 5, "min": 1, "max": 15, "step": 1},
            {"key": "mode", "label": "档位", "kind": "select", "options": list(MODES), "default": "均衡"},
            _size_field(H3_SIZES, "横屏 480p"),
            _wh_field("width", "宽", 864), _wh_field("height", "高", 480),
            {"key": "audio", "label": "要声音", "kind": "bool", "default": True},
            {"key": "seed", "label": "种子", "kind": "seed", "default": -1},
        ],
    },
    {
        "type": "frames", "name": "视频抽帧", "cat": "处理", "icon": "solar:gallery-send-bold",
        "desc": "从已有视频里取一帧当图片用（接上一段继续做）",
        "in": [], "out": [{"key": "image", "type": "IMAGE"}],
        "fields": [
            {"key": "file", "label": "选视频", "kind": "video", "default": ""},
            {"key": "which", "label": "取哪一帧", "kind": "select", "options": ["首帧", "尾帧"], "default": "尾帧",
             "hint": "接上一段视频时取尾帧"},
        ],
    },
    {
        "type": "resize", "name": "改画幅", "cat": "处理", "icon": "solar:crop-minimalistic-bold",
        "desc": "把长边缩到指定大小，保持比例（不改内容）",
        "in": [{"key": "image", "type": "IMAGE", "label": "图片"}],
        "out": [{"key": "image", "type": "IMAGE"}],
        "fields": [
            {"key": "largest", "label": "长边像素", "kind": "select",
             "options": ["512", "768", "1024", "1344", "1920"], "default": "1344"},
        ],
    },
]

MODULE_BY_TYPE = {m["type"]: m for m in MODULES}


def module_payload():
    """给前端的模块库（不含实现）。"""
    return [{"type": m["type"], "name": m["name"], "cat": m["cat"], "icon": m["icon"], "desc": m["desc"],
             "in": m["in"], "out": m["out"], "fields": m["fields"]} for m in MODULES]


# ---- 参数 ----
def _coerce(fields, params):
    """按字段表把前端/解析器给的参数转成节点要的类型。只做类型转换与 schema 边界。"""
    out = {}
    given = params or {}
    for f in fields:
        k, kind = f["key"], f["kind"]
        v = given.get(k, f.get("default"))
        if kind in ("int", "seed"):
            try:
                v = int(float(v))
            except (TypeError, ValueError):
                v = int(f.get("default") or 0)
            if kind == "int":
                if f.get("min") is not None:
                    v = max(int(f["min"]), v)
                if f.get("max") is not None:
                    v = min(int(f["max"]), v)
        elif kind == "float":
            try:
                v = float(v)
            except (TypeError, ValueError):
                v = float(f.get("default") or 0.0)
            if f.get("min") is not None:
                v = max(float(f["min"]), v)
            if f.get("max") is not None:
                v = min(float(f["max"]), v)
        elif kind == "bool":
            v = bool(v)
        else:
            v = "" if v is None else str(v)
        out[k] = v
    return out


def _wh(p, table):
    """画幅：选了预设就用预设，选「自定义」才读宽高。"""
    if p.get("size") in table:
        return table[p["size"]]
    return int(p.get("width") or 864), int(p.get("height") or 480)


def _seed(v):
    if int(v) < 0:
        import random
        return random.randrange(0, 2 ** 31)
    return int(v)


# ---- 子图片段：每个函数产出若干节点，并返回自己的输出端口接在哪里 ----
class Compiler(object):
    def __init__(self):
        self.nodes = {}

    def add(self, ctype, inputs=None):
        nid = str(len(self.nodes) + 1)
        self.nodes[nid] = {"class_type": ctype, "inputs": inputs or {}}
        return nid


def _frag_image(c, p, ins):
    n = c.add("LoadImage", {"image": p["file"]})
    return {"image": (n, 0)}


def _frag_t2i(c, p, ins):
    w, h = _wh(p, SD_SIZES)
    ck = c.add("CheckpointLoaderSimple", {"ckpt_name": SD_CKPT})
    vae = c.add("VAELoader", {"vae_name": SD_VAE})
    pos = c.add("CLIPTextEncode", {"text": p["prompt"], "clip": [ck, 1]})
    neg = c.add("CLIPTextEncode", {"text": p["negative"] or SD_NEGATIVE, "clip": [ck, 1]})
    lat = c.add("EmptyLatentImage", {"width": w, "height": h, "batch_size": p["count"]})
    ks = c.add("KSampler", {"model": [ck, 0], "seed": _seed(p["seed"]), "steps": p["steps"], "cfg": p["cfg"],
                            "sampler_name": "dpmpp_2m", "scheduler": "karras", "positive": [pos, 0],
                            "negative": [neg, 0], "latent_image": [lat, 0], "denoise": 1.0})
    dec = c.add("VAEDecode", {"samples": [ks, 0], "vae": [vae, 0]})
    return {"image": (dec, 0)}


def _frag_edit(c, p, ins):
    src = ins["image"]
    unet = c.add("UNETLoader", {"unet_name": QWEN21_UNET, "weight_dtype": "default"})
    clip = c.add("CLIPLoader", {"clip_name": QWEN21_CLIP, "type": "qwen_image", "device": "default"})
    vae = c.add("VAELoader", {"vae_name": QWEN21_VAE})
    cache = c.add("QwenImage21Cache", {"model": [unet, 0], "device": "auto", "dtype": "default"})
    te = c.add("TextEncodeQwenImage21", {"clip": [clip, 0], "prompt": p["prompt"], "negative_prompt": "",
                                         "vae": [vae, 0], "resolution": QWEN21_RESOLUTION,
                                         "images.image_1": list(src)})
    ks = c.add("KSampler", {"model": [cache, 0], "seed": _seed(p["seed"]), "steps": p["steps"], "cfg": 1.0,
                            "sampler_name": "euler", "scheduler": "simple", "positive": [te, 0],
                            "negative": [te, 1], "latent_image": [te, 2], "denoise": 1.0})
    dec = c.add("VAEDecode", {"samples": [ks, 0], "vae": [vae, 0]})
    return {"image": (dec, 0)}


def _frag_h3(c, p, ins):
    w, h = _wh(p, H3_SIZES)
    mode = MODES.get(p["mode"], MODES["标准"])
    length = seconds_to_length(p["seconds"])
    unet = c.add("UNETLoader", {"unet_name": H3_UNET, "weight_dtype": "default"})
    clip = c.add("CLIPLoader", {"clip_name": H3_CLIP, "type": "minimax", "device": "default"})
    vae = c.add("VAELoader", {"vae_name": H3_VAE_VIDEO})
    node_inputs = {"clip": [clip, 0], "vae": [vae, 0], "prompt": p["prompt"] + H3_AVOID,
                   "width": w, "height": h, "length": length}
    # 上游给的都是 IMAGE 连线，直接当首帧/尾帧，不用再插 LoadImage
    if ins.get("image"):
        node_inputs["first_frame"] = list(ins["image"])
    if ins.get("first"):
        node_inputs["first_frame"] = list(ins["first"])
    if ins.get("last"):
        node_inputs["last_frame"] = list(ins["last"])
    video = c.add("MiniMaxH3ImageToVideo", node_inputs)
    model_src = unet
    if mode["turbo"]:
        model_src = c.add("LoraLoaderModelOnly", {"model": [unet, 0], "lora_name": H3_LORA, "strength_model": 1.0})
    patch = c.add("MiniMaxH3MemoryEfficientSageAttentionPatch", {"model": [model_src, 0]})
    guider = c.add("BasicGuider", {"model": [patch, 0], "conditioning": [video, 0]})
    sigmas = c.add("BasicScheduler", {"model": [patch, 0], "scheduler": "simple", "steps": mode["steps"], "denoise": 1.0})
    sampler = c.add("KSamplerSelect", {"sampler_name": "res_multistep"})
    noise = c.add("RandomNoise", {"noise_seed": _seed(p["seed"])})
    sampled = c.add("SamplerCustomAdvanced", {"noise": [noise, 0], "guider": [guider, 0], "sampler": [sampler, 0],
                                              "sigmas": [sigmas, 0], "latent_image": [video, 1]})
    frames = c.add("VAEDecode", {"samples": [sampled, 0], "vae": [vae, 0]})
    if p["audio"]:
        vae_a = c.add("VAELoader", {"vae_name": H3_VAE_AUDIO})
        sound = c.add("VAEDecodeAudio", {"samples": [sampled, 0], "vae": [vae_a, 0]})
        return {"video": (c.add("CreateVideo", {"images": [frames, 0], "fps": 24, "audio": [sound, 0]}), 0)}
    return {"video": (c.add("CreateVideo", {"images": [frames, 0], "fps": 24}), 0)}


def _frag_i2i(c, p, ins):
    ck = c.add("CheckpointLoaderSimple", {"ckpt_name": SD_CKPT})
    vae = c.add("VAELoader", {"vae_name": SD_VAE})
    pos = c.add("CLIPTextEncode", {"text": p["prompt"], "clip": [ck, 1]})
    neg = c.add("CLIPTextEncode", {"text": p["negative"] or SD_NEGATIVE, "clip": [ck, 1]})
    enc = c.add("VAEEncode", {"pixels": list(ins["image"]), "vae": [vae, 0]})
    ks = c.add("KSampler", {"model": [ck, 0], "seed": _seed(p["seed"]), "steps": p["steps"], "cfg": p["cfg"],
                            "sampler_name": "dpmpp_2m", "scheduler": "karras", "positive": [pos, 0],
                            "negative": [neg, 0], "latent_image": [enc, 0], "denoise": p["denoise"]})
    dec = c.add("VAEDecode", {"samples": [ks, 0], "vae": [vae, 0]})
    return {"image": (dec, 0)}


def _frag_frames(c, p, ins):
    """已有视频 -> 一帧图片。取尾帧就是「接上一段继续做」的那条路。"""
    v = c.add("LoadVideo", {"file": p["file"]})
    comp = c.add("GetVideoComponents", {"video": [v, 0]})
    if p["which"] == "尾帧":
        comp = c.add("ReverseImageBatch", {"images": [comp, 0]})
    pick = c.add("ImageFromBatch", {"image": [comp, 0], "batch_index": 0, "length": 1})
    return {"image": (pick, 0)}


def _frag_resize(c, p, ins):
    n = c.add("ImageScaleToMaxDimension", {"image": list(ins["image"]), "upscale_method": "lanczos",
                                           "largest_size": int(p["largest"])})
    return {"image": (n, 0)}


def _frag_upscale(c, p, ins):
    src = ins["image"]
    ck = c.add("CheckpointLoaderSimple", {"ckpt_name": SD_CKPT})
    vae = c.add("VAELoader", {"vae_name": SD_VAE})
    enc = c.add("VAEEncode", {"pixels": list(src), "vae": [vae, 0]})
    big = c.add("LatentUpscaleBy", {"samples": [enc, 0], "upscale_method": "bislerp", "scale_by": p["scale"]})
    pos = c.add("CLIPTextEncode", {"text": "highly detailed, sharp focus, best quality", "clip": [ck, 1]})
    neg = c.add("CLIPTextEncode", {"text": SD_NEGATIVE, "clip": [ck, 1]})
    ks = c.add("KSampler", {"model": [ck, 0], "seed": _seed(p["seed"]), "steps": p["steps"], "cfg": 4.5,
                            "sampler_name": "dpmpp_2m", "scheduler": "karras", "positive": [pos, 0],
                            "negative": [neg, 0], "latent_image": [big, 0], "denoise": p["denoise"]})
    dec = c.add("VAEDecode", {"samples": [ks, 0], "vae": [vae, 0]})
    return {"image": (dec, 0)}


def _frag_out_image(c, p, ins):
    c.add("SaveImage", {"images": list(ins["image"]), "filename_prefix": p["prefix"]})
    return {}


def _frag_out_video(c, p, ins):
    c.add("SaveVideo", {"video": list(ins["video"]), "filename_prefix": p["prefix"], "format": "auto"})
    return {}


_FRAGMENTS = {"image": _frag_image, "t2i": _frag_t2i, "edit": _frag_edit, "i2i": _frag_i2i,
              "i2v": _frag_h3, "t2v": _frag_h3, "flf2v": _frag_h3, "frames": _frag_frames,
              "resize": _frag_resize, "upscale": _frag_upscale,
              "out_image": _frag_out_image, "out_video": _frag_out_video}

PROMPT_TYPES = ("t2i", "edit", "i2i", "i2v", "t2v", "flf2v")


# ---- 装配 ----
class GraphError(ValueError):
    pass


def compile_graph(mods, links):
    """模块图 -> API 格式工作流。返回 (prompt, 摘要)。

    只做结构上的事：拓扑排序、接端口、塞参数。连线/端口不对时抛 GraphError，
    错误信息写成用户看得懂的话（哪个模块的哪个口没接），不是 node id。
    """
    if not mods:
        raise GraphError("画布上一个模块都没有")
    by_id = {}
    for m in mods:
        if m["type"] not in MODULE_BY_TYPE:
            raise GraphError("不认识的模块：%s" % m.get("type"))
        by_id[str(m["id"])] = m

    deps = {}          # 模块 -> {入口: 上游模块}
    for mid, m in by_id.items():
        deps[mid] = {}
    for l in links or []:
        try:
            fm, fp = str(l["from"][0]), l["from"][1]
            tm, tp = str(l["to"][0]), l["to"][1]
        except (KeyError, IndexError, TypeError):
            raise GraphError("有一条连线格式不对：%r" % (l,))
        if fm not in by_id or tm not in by_id:
            raise GraphError("连线指向了画布上不存在的模块")
        outs = [o["key"] for o in MODULE_BY_TYPE[by_id[fm]["type"]]["out"]]
        ins = [i["key"] for i in MODULE_BY_TYPE[by_id[tm]["type"]]["in"]]
        if fp not in outs:
            raise GraphError("「%s」没有叫「%s」的输出口" % (MODULE_BY_TYPE[by_id[fm]["type"]]["name"], fp))
        if tp not in ins:
            raise GraphError("「%s」没有叫「%s」的输入口" % (MODULE_BY_TYPE[by_id[tm]["type"]]["name"], tp))
        deps[tm][tp] = fm

    order, seen = [], {}

    def visit(mid, stack):
        if seen.get(mid) == 2:
            return
        if seen.get(mid) == 1:
            raise GraphError("模块接成环了：%s" % " → ".join(MODULE_BY_TYPE[by_id[x]["type"]]["name"] for x in stack + [mid]))
        seen[mid] = 1
        for port, up in deps[mid].items():
            visit(up, stack + [mid])
        seen[mid] = 2
        order.append(mid)

    for mid in by_id:
        visit(mid, [])

    c = Compiler()
    outs_of = {}
    summary = []
    for mid in order:
        m = by_id[mid]
        d = MODULE_BY_TYPE[m["type"]]
        params = _coerce(d["fields"], m.get("params"))
        ins = {}
        for port in d["in"]:
            up = deps[mid].get(port["key"])
            if up is None:
                if port.get("optional"):
                    continue
                raise GraphError("「%s」的「%s」还没接图" % (d["name"], port["label"]))
            ins[port["key"]] = outs_of[(up, _pick_port(by_id[up], mid, port["key"]))]
        outs_of.update({(mid, k): v for k, v in _FRAGMENTS[m["type"]](c, params, ins).items()})
        summary.append({"id": mid, "type": m["type"], "name": d["name"], "params": params})

    if not any(MODULE_BY_TYPE[m["type"]]["out"] == [] for m in mods):
        raise GraphError("没有接「保存图片」或「保存视频」，结果不会落盘")
    return c.nodes, summary


def _pick_port(up_mod, down_id, down_port):
    """上游有多个输出口时按类型对（图接图、视频接视频）。"""
    outs = MODULE_BY_TYPE[up_mod["type"]]["out"]
    if len(outs) == 1:
        return outs[0]["key"]
    want = "VIDEO" if down_port == "video" else "IMAGE"
    for o in outs:
        if o["type"] == want:
            return o["key"]
    return outs[0]["key"]


def validate_params(mods):
    """只查「会白跑一次生成」的明显问题，不做质量评判。"""
    notes = []
    for m in mods or []:
        d = MODULE_BY_TYPE.get(m.get("type"))
        if not d:
            continue
        p = _coerce(d["fields"], m.get("params"))
        if m["type"] in PROMPT_TYPES and not p.get("prompt", "").strip():
            notes.append("「%s」还没写提示词" % d["name"])
        if m["type"] in ("image", "frames") and not p.get("file"):
            notes.append("「%s」还没选文件" % d["name"])
        if m["type"] in ("i2v", "t2v", "flf2v"):
            w, h = _wh(p, H3_SIZES)
            if w * h > H3_AREA_CAP:
                notes.append("H3 单帧超过 %.0f 万像素容易出重复图案，%dx%d 偏大" % (H3_AREA_CAP / 10000.0, w, h))
    return notes

# ==========================================================================
# 白话文 -> 模块图（纯规则：词典 + 正则，不联网、不调用任何模型）
#
# 做法：先把「指令」和「画面内容」分开 —— 指令用词典抽成槽位，剩下的字就是画面描述。
# 分开之后意图就确定了，每种意图对应一条固定模块链，槽位直接填进参数。
# 抽错的代价只是某个词进了提示词，不会像大模型那样整条链路跑偏；
# 而且 read 会把「听懂了什么」原样报给用户，错了一眼能看出来。
# ==========================================================================

_FULL = {}
for _i in range(10):
    _FULL[chr(0xFF10 + _i)] = str(_i)
for _c in range(26):
    _FULL[chr(0xFF21 + _c)] = chr(ord("A") + _c)
    _FULL[chr(0xFF41 + _c)] = chr(ord("a") + _c)
_FULL.update({"：": ":", "，": ",", "。": ".", "、": ",", "；": ";", "（": "(", "）": ")",
              "【": "[", "】": "]", "“": '"', "”": '"', "‘": "'", "’": "'",
              "！": "!", "？": "?", "×": "x", "＊": "*", "－": "-", "～": "~", "　": " "})


def _norm(text):
    return "".join(_FULL.get(ch, ch) for ch in (text or "")).strip()


class _Mask(object):
    """一边抽槽位一边把抽走的字挖掉，剩下的就是画面描述。"""

    def __init__(self, text):
        self.text = text
        self.keep = bytearray(b"\x01" * len(text))

    def take(self, pattern, flags=0):
        for m in re.finditer(pattern, self.text, flags):
            s, e = m.span()
            if any(self.keep[s:e]):
                for i in range(s, e):
                    self.keep[i] = 0
                return m
        return None

    def take_all(self, pattern, flags=0):
        """挖掉所有命中并返回条数（意图词要一边计分一边挖掉，否则会留在提示词里）。"""
        n = 0
        for m in re.finditer(pattern, self.text, flags):
            s, e = m.span()
            if any(self.keep[s:e]):
                for i in range(s, e):
                    self.keep[i] = 0
                n += 1
        return n

    def drop_before(self, pos):
        for i in range(max(0, min(pos, len(self.keep)))):
            self.keep[i] = 0

    def rest(self):
        return "".join(ch for ch, k in zip(self.text, self.keep) if k)


_CN_DIGIT = {"零": 0, "一": 1, "两": 2, "二": 2, "三": 3, "四": 4, "五": 5,
             "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}


def _cn_num(s):
    """十 / 十五 / 二十 / 二十三 -> 10 / 15 / 20 / 23；不是中文数字就返回 None。"""
    if not s or any(ch not in _CN_DIGIT for ch in s):
        return None
    if s == "十":
        return 10
    if "十" in s:
        a, _, b = s.partition("十")
        return (_CN_DIGIT[a] if a else 1) * 10 + (_CN_DIGIT[b] if b else 0)
    return _CN_DIGIT[s]


# 意图关键词：强信号 3 分，弱信号 1 分。命中最多者胜，平手按 t2i -> edit -> i2v -> t2v -> upscale 取先。
INTENT_WORDS = {
    "upscale": {"放大": 3, "高清化": 3, "超分": 3, "提高分辨率": 3, "分辨率翻倍": 3, "变清晰": 2, "清晰一点": 2},
    "video": {"文生视频": 3, "图生视频": 3, "生视频": 3, "出视频": 3, "动起来": 3, "视频": 3, "短片": 2,
              "片段": 2, "动画": 2, "运镜": 2, "镜头运动": 2, "帧": 1, "秒": 1, "fps": 2, "配音": 1, "音效": 1},
    "i2i": {"图生图": 3, "重绘": 3, "风格化": 3, "换画风": 3, "换个画风": 3, "重画": 3, "转成": 2, "照着": 2},
    "edit": {"改图": 3, "修图": 3, "换成": 3, "改成": 3, "替换": 3, "换个": 3, "扩图": 3,
             "上色": 3, "在原图": 2, "保持人脸": 2, "去掉": 2,
             "删除": 2, "加上": 2, "加个": 2, "编辑": 2, "修改": 2, "抠": 2},
    "t2i": {"文生图": 3, "生成图": 2, "出图": 2, "画一": 2, "画张": 2, "画个": 2, "画幅": 1, "插画": 2,
            "海报": 2, "壁纸": 2, "头像": 2, "封面": 2, "logo": 2, "图片": 1, "一张图": 2},
}

MODES_HINT = [("极速", ("极速", "草稿", "最快", "快速", "草图", "先看看")),
              ("均衡", ("均衡", "平衡", "日常")),
              ("高清", ("高清", "精细", "成片", "最高画质", "最好", "精细一点")),
              ("标准", ("标准", "正常", "正式"))]


def _parse_slots(text):
    """把一句话拆成 (槽位, 剩余的画面描述)。"""
    m = _Mask(text)
    s = {"image": "", "width": 0, "height": 0, "size": "", "seconds": 0.0, "fps": 0,
         "steps": 0, "cfg": 0.0, "seed": None, "count": 0, "mode": "", "scale": 0.0,
         "audio": None, "negative": "", "model": "", "hits": []}

    def hit():
        s["hits"].append(1)

    # 文件名（放在最前面，文件名里可能带数字）
    f = m.take(r"([^\s,，。;；:、()（）\[\]]+\.(?:png|jpe?g|webp|bmp))", re.I)
    if f:
        s["image"] = f.group(1)

    # 显式分辨率 1024x768
    r = m.take(r"(\d{2,5})\s*[x*]\s*(\d{2,5})", re.I)
    if r:
        s["width"], s["height"], s["size"] = int(r.group(1)), int(r.group(2)), CUSTOM
        hit()

    # 比例 16:9
    r = m.take(r"\b(\d{1,2}):(\d{1,2})\b")
    if r:
        s["ratio"] = (int(r.group(1)), int(r.group(2)))
        hit()

    # 画幅词
    for word, key in (("竖屏", "竖"), ("竖版", "竖"), ("竖构图", "竖"), ("手机壁纸", "竖"),
                      ("横屏", "横"), ("横版", "横"), ("横构图", "横"), ("宽屏", "宽"), ("带鱼屏", "宽"),
                      ("方图", "方"), ("正方形", "方"), ("头像", "方")):
        if m.take(re.escape(word)):
            s["size"] = key
            hit()

    # 清晰度预设
    p = m.take(r"\b(480p|720p|1080p|2k|4k|8k)\b", re.I)
    if p:
        s["preset"] = p.group(1).lower()
        hit()

    # 时长：阿拉伯数字或中文数字
    d = m.take(r"(\d+(?:\.\d+)?)\s*(?:秒钟|秒|s\b|sec)")
    if d:
        s["seconds"] = float(d.group(1))
        hit()
    else:
        d = m.take(r"([一二两三四五六七八九十]{1,3})\s*(?:秒钟|秒)")
        if d and _cn_num(d.group(1)):
            s["seconds"] = float(_cn_num(d.group(1)))
            hit()

    f = m.take(r"(\d+)\s*fps", re.I)
    if f:
        s["fps"] = int(f.group(1))
        hit()
    st = m.take(r"(\d+)\s*步")
    if st:
        s["steps"] = int(st.group(1))
        hit()
    c = m.take(r"cfg\s*[:=]?\s*(\d+(?:\.\d+)?)", re.I)
    if c:
        s["cfg"] = float(c.group(1))
        hit()
    sd = m.take(r"(?:种子|seed)\s*[:=]?\s*(\d+)", re.I)
    if sd:
        s["seed"] = int(sd.group(1))
        hit()
    n = m.take(r"(?:出|要|给我|来)?\s*(\d+)\s*张")
    if n and int(n.group(1)) >= 1:
        s["count"] = int(n.group(1))
        hit()
    else:                       # 「两张」「三张」；不带「一」以免吃掉「一张雪中小木屋」里的数量词
        n = m.take(r"([二两三四五六七八九十])\s*张")
        if n:
            s["count"] = _cn_num(n.group(1)) or 0
            hit()
    sc = m.take(r"(\d+(?:\.\d+)?)\s*倍")
    if sc:
        s["scale"] = float(sc.group(1))
        hit()
    else:
        sc = m.take(r"([一二两三四五六七八九十])\s*倍")
        if sc:
            s["scale"] = float(_cn_num(sc.group(1)) or 0)
            hit()

    for mode, words in MODES_HINT:
        got = False
        for w in words:
            if m.take(re.escape(w)):
                got = True
        if got:
            s["mode"] = mode
            hit()
            break

    if m.take(r"无声|静音|不要声音|不用声音|别出声"):
        s["audio"] = False
        hit()
    elif m.take(r"要声音|带声音|有声|配音|原生音频|音效"):
        s["audio"] = True
        hit()

    neg = m.take(r"(?:不要|别出现|别用|负面词[:：]?|排除)([^,，。;；]{1,40})")
    if neg:
        s["negative"] = neg.group(1).strip()
        hit()

    mo = m.take(r"\b(minimax|h3|sdxl|realvis|qwen|wan ?2\.?2)\b", re.I)
    if mo:
        s["model"] = mo.group(1).lower()
        hit()

    for w in MASK_WORDS:
        m.take(re.escape(w))
    for w in ("这段视频", "这个视频", "输入图"):
        m.take(re.escape(w))

    return s, m


def _tidy(text):
    """剩下的画面描述：削掉两头的连接词和标点，别把指令词尾巴留在提示词里。"""
    # 「一」只在后面真跟着量词时才吃掉：要留住「一只猫」里的数量词（英文要 a cat），
    # 又要削掉「画一张…」里的「画一张」。
    lead = r"^(?:[\s,.;:、]+|帮我|请|麻烦|给我|我要|我想|想要|然后|现在|直接|用这个|用这张|生成|创建|做|搭|建|搞|弄|画|来|出|把|给)(?:一(?=[张个幅条段部]))?(?:张|个|幅|条|段|部)?"
    for _ in range(8):
        t = re.sub(lead, "", text)
        t = re.sub(r"^[\s,.;:、]+", "", t)
        if t == text:
            break
        text = t
    # 挖掉指令后常留下「，，」这种空片段，按标点切开只留非空的（空格不切，英文词靠它分隔）
    return ",".join(p.strip() for p in re.split(r"[,.;:、]+", text) if p.strip())


# 只有这些「纯标签」才从提示词里挖掉。意图词不挖 —— 「换成」「保持人脸」既是意图
# 信号又是改图指令本身，挖掉就等于把指令删了。
MASK_WORDS = ("文生图", "图生图", "文生视频", "图生视频", "生成视频", "生视频", "出视频", "生成图", "出图",
              "改图", "修图", "超分", "高清化", "提高分辨率", "扩图", "素材图", "参考图", "参考照片",
              "首帧图", "生成一段", "生成一个", "帮我", "麻烦", "做一个", "做个", "视频",
              "这张图", "这个图", "这幅图", "原图", "当前图")


def _score_intent(text, slots):
    score = {k: 0 for k in INTENT_WORDS}
    for intent, words in INTENT_WORDS.items():
        for w, w8 in words.items():
            if w in text:
                score[intent] += w8
    if slots.get("seconds") or slots.get("fps"):
        score["video"] += 3
    if slots["image"]:
        score["edit"] += 1
    if slots["scale"]:
        score["upscale"] += 3
    if slots["model"] in ("h3", "minimax"):
        score["video"] += 3
    if slots["model"] == "qwen":
        score["edit"] += 2
    if slots["model"] in ("sdxl", "realvis"):
        score["t2i"] += 2
    best = max(score.values())
    if best <= 0:
        return ""
    for k in ("upscale", "video", "edit", "i2i", "t2i"):
        if score[k] == best:
            return k
    return ""


# ---- 中文 -> 英文小词典（只服务 SDXL / Qwen-Image 2.1；H3 直接用中文，和导播台一致）----
# 词性：d 数量词 / a 形容词 / n 名词 / l 方位短语 / v 动词短语 / s 风格 / q 画质 / p 介词 / k 丢弃
WORDS = [
    ("一只", "a", "d"), ("一个", "a", "d"), ("一张", "a", "d"), ("一位", "a", "d"), ("一名", "a", "d"),
    ("一群", "a group of", "d"), ("两个", "two", "d"), ("三位", "three", "d"), ("这", "this", "d"), ("那", "that", "d"),
    ("的", "", "k"), ("了", "", "k"), ("着", "", "k"), ("地", "", "k"), ("得", "", "k"), ("之", "", "k"),
    ("和", "and", "k"), ("与", "and", "k"), ("以及", "and", "k"), ("把", "", "k"), ("被", "", "k"),
    ("在", "in", "p"), ("从", "from", "p"), ("朝", "toward", "p"), ("向", "toward", "p"), ("往", "toward", "p"),
    ("中", "", "l"), ("里", "", "l"), ("上", "", "l"), ("下", "", "l"), ("旁边", "beside", "l"), ("前面", "in front of", "l"),
    ("雪中", "in the snow", "l"), ("雪地里", "in the snowfield", "l"), ("雨中", "in the rain", "l"),
    ("水中", "in the water", "l"), ("山上", "on the mountain", "l"), ("海边", "by the sea", "l"),
    ("街上", "on the street", "l"), ("室内", "indoors", "l"), ("户外", "outdoors", "l"), ("天空中", "in the sky", "l"),
    ("背景", "background", "n"), ("前景", "foreground", "n"), ("桌面", "desktop", "l"), ("窗前", "by the window", "l"),
    ("夜晚", "at night", "l"), ("清晨", "at dawn", "l"), ("黄昏", "at dusk", "l"), ("正午", "at noon", "l"),
    ("逆光", "backlit", "a"), ("侧光", "side lit", "a"), ("柔光", "soft light", "a"), ("霓虹", "neon light", "a"),
    ("小", "small", "a"), ("大", "large", "a"), ("巨大", "huge", "a"), ("古老", "ancient", "a"), ("破旧", "weathered", "a"),
    ("新", "new", "a"), ("红", "red", "a"), ("红色", "red", "a"), ("蓝", "blue", "a"), ("蓝色", "blue", "a"),
    ("绿", "green", "a"), ("绿色", "green", "a"), ("金色", "golden", "a"), ("银", "silver", "a"), ("黑色", "black", "a"),
    ("白色", "white", "a"), ("透明", "transparent", "a"), ("金属", "metal", "a"), ("木质", "wooden", "a"),
    ("玻璃", "glass", "a"), ("毛茸茸", "fluffy", "a"), ("可爱", "cute", "a"), ("美丽", "beautiful", "a"),
    ("神秘", "mysterious", "a"), ("诡异", "eerie", "a"), ("温暖", "warm", "a"), ("寒冷", "cold", "a"),
    ("人", "person", "n"), ("男人", "man", "n"), ("女人", "woman", "n"), ("女孩", "girl", "n"), ("男孩", "boy", "n"),
    ("老人", "old man", "n"), ("孩子", "child", "n"), ("少女", "young woman", "n"), ("少年", "young man", "n"),
    ("武士", "warrior", "n"), ("机器人", "robot", "n"), ("厨师", "chef", "n"), ("医生", "doctor", "n"),
    ("士兵", "soldier", "n"), ("猫", "cat", "n"), ("小猫", "kitten", "n"), ("狗", "dog", "n"), ("鸟", "bird", "n"),
    ("马", "horse", "n"), ("龙", "dragon", "n"), ("狐狸", "fox", "n"),
    ("山", "mountain", "n"), ("雪山", "snow mountain", "n"), ("湖", "lake", "n"), ("海", "sea", "n"),
    ("森林", "forest", "n"), ("树", "tree", "n"), ("花", "flower", "n"), ("草", "grass", "n"), ("雪", "snow", "n"),
    ("雨", "rain", "n"), ("云", "cloud", "n"), ("太阳", "sun", "n"), ("月亮", "moon", "n"), ("星空", "starry sky", "n"),
    ("沙漠", "desert", "n"), ("瀑布", "waterfall", "n"), ("河", "river", "n"), ("岛", "island", "n"),
    ("木屋", "wooden cabin", "n"), ("小屋", "small house", "n"), ("房子", "house", "n"), ("城堡", "castle", "n"),
    ("城市", "city", "n"), ("街道", "street", "n"), ("桥", "bridge", "n"), ("船", "boat", "n"), ("汽车", "car", "n"),
    ("自行车", "bicycle", "n"), ("飞机", "airplane", "n"), ("火车", "train", "n"), ("书", "book", "n"),
    ("杯子", "cup", "n"), ("桌子", "table", "n"), ("椅子", "chair", "n"), ("窗户", "window", "n"), ("门", "door", "n"),
    ("灯", "lamp", "n"), ("伞", "umbrella", "n"), ("气球", "balloon", "n"), ("花瓶", "vase", "n"),
    ("蛋糕", "cake", "n"), ("咖啡", "coffee", "n"), ("吉他", "guitar", "n"), ("相机", "camera", "n"),
    ("外套", "jacket", "n"), ("衣服", "clothes", "n"), ("头发", "hair", "n"), ("脸", "face", "n"),
    ("奔跑", "running", "v"), ("行走", "walking", "v"), ("站立", "standing", "v"), ("坐着", "sitting", "v"),
    ("躺着", "lying down", "v"), ("跳跃", "jumping", "v"), ("飞翔", "flying", "v"), ("漂浮", "floating", "v"),
    ("微笑", "smiling", "v"), ("回头", "looking back", "v"), ("挥手", "waving", "v"), ("喝水", "drinking", "v"),
    ("阅读", "reading", "v"), ("战斗", "fighting", "v"), ("跳舞", "dancing", "v"), ("看向镜头", "looking at camera", "v"),
    ("重绘", "repaint", "v"), ("风格化", "stylize", "v"), ("成", "", "k"), ("画风", "", "k"),
    ("换成", "replace with", "v"), ("改成", "change to", "v"), ("变成", "turn into", "v"), ("去掉", "remove", "v"),
    ("加上", "add", "v"), ("保持", "keep", "v"), ("不变", "unchanged", "v"),
    ("写实", "photorealistic", "s"), ("照片写实", "photorealistic", "s"), ("电影感", "cinematic", "s"),
    ("电影质感", "cinematic film look", "s"), ("纪实", "documentary style", "s"), ("动漫", "anime style", "s"),
    ("日式动画", "anime style", "s"), ("赛博朋克", "cyberpunk", "s"), ("蒸汽朋克", "steampunk", "s"),
    ("水彩", "watercolor", "s"), ("油画", "oil painting", "s"), ("3d渲染", "3d render", "s"),
    ("像素风", "pixel art", "s"), ("复古", "retro", "s"), ("极简", "minimalist", "s"), ("暗黑", "dark moody", "s"),
    ("梦幻", "dreamy", "s"), ("超现实", "surreal", "s"), ("国风", "chinese style", "s"), ("水墨", "ink wash", "s"),
    ("插画", "illustration", "s"), ("高清", "high resolution", "q"), ("超清", "ultra sharp", "q"),
    ("精细", "finely detailed", "q"), ("细节丰富", "rich details", "q"), ("杰作", "masterpiece", "q"),
]

_BY_FIRST = {}
for _w in WORDS:
    _BY_FIRST.setdefault(_w[0][0], []).append(_w)
for _k in _BY_FIRST:
    _BY_FIRST[_k].sort(key=lambda t: -len(t[0]))

DRAW_STYLES = {"动漫", "日式动画", "水彩", "油画", "3d渲染", "像素风", "国风", "水墨", "插画"}
PHOTO_SUFFIX = "sharp focus, photorealistic, high detail, cinematic lighting"
DRAW_SUFFIX = "highly detailed, best quality, sharp focus"
EDIT_TAIL = "keep everything else unchanged, preserve the face, hair, clothing and background"


def _clause_english(clause):
    """改图最常说的是「把 A 换成 B」。中文是「把」字句，逐词直译会散架，单独给它一条规则。"""
    m = re.match(r"^把?(.{1,20}?)(?:换成|改成|变成|换为|改为|替换成|替换为)(.{1,20})$", clause)
    if m:
        a, b = to_english(m.group(1)).strip(), to_english(m.group(2)).strip()
        if a and b:
            return "replace the %s with %s" % (a, b)
    m = re.match(r"^把?(.{1,20}?)(?:去掉|删掉|删除|移除)$", clause)
    if m:
        a = to_english(m.group(1)).strip()
        if a:
            return "remove the %s" % a
    return to_english(clause)


def edit_instruction(text):
    """按小句拼指令：「保持/不变」这类由 EDIT_TAIL 统一兜住，不要混进替换目标里。"""
    parts = []
    for clause in re.split(r"[,.;:、]+", text):
        clause = clause.strip()
        if not clause or re.search(r"保持|不变|别动|不要改变|其余|其他", clause):
            continue
        en = _clause_english(clause)
        if en:
            parts.append(en)
    return ", ".join(parts)


def _tokenize(text):
    out, i, n = [], 0, len(text)
    while i < n:
        cands = _BY_FIRST.get(text[i])
        picked = None
        for zh, en, kind in cands or ():
            if text.startswith(zh, i):
                picked = (zh, en, kind)
                break
        if picked:
            out.append(picked)
            i += len(picked[0])
        else:
            ch = text[i]
            if out and out[-1][2] == "x":
                out[-1] = (out[-1][0] + ch, out[-1][1] + ch, "x")
            else:
                out.append((ch, ch, "x"))
            i += 1
    return out


def to_english(text):
    """词典直译：够 SDXL 用。中文的修饰语在名词前，英文的方位短语在名词后，所以先攒后拼。"""
    out, det, adj, loc, pre, style, quality = [], None, None, None, None, [], []
    for zh, en, kind in _tokenize(text):
        if kind == "k" or not en:
            continue
        if kind == "d":
            det = en
        elif kind == "a":
            adj = (adj + " " + en) if adj else en
        elif kind == "p":
            pre = en
        elif kind == "l":
            if loc and out:
                out[-1] += " " + loc
            loc = en
        elif kind == "n":
            np_ = " ".join(x for x in (det, adj, en, loc) if x)
            if pre:
                np_, pre = pre + " " + np_, None
            out.append(np_)
            det = adj = loc = None
        elif kind == "v":
            if loc and out:
                out[-1] += " " + loc
                loc = None
            out.append(en)
        elif kind == "s":
            style.append(en)
        elif kind == "q":
            quality.append(en)
        elif not re.fullmatch(r"[s,.;:、!?]+", en):
            out.append(en)
    tail = " ".join(x for x in (det, adj, loc) if x)
    if tail:
        if out:
            out[-1] += " " + tail
        else:
            out.append(tail)
    s = ", ".join(x for x in out if x.strip())
    for extra in (style, quality):
        if extra:
            s = (s + ", " + ", ".join(extra)) if s else ", ".join(extra)
    return s.strip(" ,")

# ---- 意图 -> 固定模块链 ----
CHAIN = {"t2i": ("t2i", "out_image"), "i2i": ("image", "i2i", "out_image"), "edit": ("image", "edit", "out_image"),
         "upscale": ("image", "upscale", "out_image"),
         "i2v": ("image", "i2v", "out_video"), "t2v": ("t2v", "out_video")}
INTENT_NAME = {"t2i": "文生图", "i2i": "图生图", "edit": "改图", "upscale": "放大",
               "i2v": "图生视频", "t2v": "文生视频"}
SD_PICK = {"横": "横屏 16:9", "竖": "竖屏 9:16", "方": "方图 1:1", "宽": "宽屏 21:9"}
H3_PICK = {"横": "横屏 480p", "竖": "竖屏 480p", "方": "方图", "宽": "横屏 720p"}


def _want_aspect(slots):
    if slots.get("size"):
        return slots["size"]
    r = slots.get("ratio")
    if r:
        a, b = r
        return "方" if a == b else "竖" if b > a else "宽" if a >= 2 * b else "横"
    return ""


def _size_key(slots, pick, table, default):
    if slots.get("size") == CUSTOM:
        return CUSTOM
    want = _want_aspect(slots)
    key = pick.get(want) or default
    for k in table:
        if want and want in k:
            key = k
            break
    if want == "宽" and pick is H3_PICK:
        key = "横屏 720p"
    return key


def _unknown_cjk(text):
    """没进词典的中文词（会原样留在英文提示词里，得让用户知道）。"""
    seen, out = set(), []
    for zh, _en, kind in _tokenize(text):
        if kind == "x" and re.search(r"[\u4e00-\u9fff]", zh) and zh not in seen:
            seen.add(zh)
            out.append(zh)
    return out


def _autolink(mods):
    """按端口类型把链上的模块依次接起来（图接图、视频接视频）。"""
    links, prev = [], None
    for m in mods:
        d = MODULE_BY_TYPE[m["type"]]
        if prev is not None and d["in"]:
            want = d["in"][0]["type"]
            port = next((o for o in MODULE_BY_TYPE[prev["type"]]["out"] if o["type"] == want), None)
            if port:
                links.append({"from": [prev["id"], port["key"]], "to": [m["id"], d["in"][0]["key"]]})
        if d["out"]:
            prev = m
    return links


def parse_text(text, image=""):
    """一句白话 -> 模块图。返回 ok=False 时 error 是给用户看的话，不要拿它当异常。"""
    norm = _norm(text)
    if not norm:
        return {"ok": False, "error": "先说一句你想做什么"}

    slots, mask = _parse_slots(norm)
    # 「文生图：」「生成一段视频：」这类冒号前的开场白整段丢掉，剩下的才是要的画面
    lab = re.match(r"^[^,:;]{1,12}:", norm)
    if lab and any(w in lab.group(0) for words in INTENT_WORDS.values() for w in words):
        mask.drop_before(lab.end())
    intent = _score_intent(norm, slots)
    notes, read = [], []

    src_img = image or slots.get("image") or ""
    if not intent:
        intent = "edit" if src_img else "t2i"
        notes.append("没听出明确意图，按「%s」搭的；改一下参数或换个说法都行" % INTENT_NAME[intent])
    if intent == "video":
        intent = "i2v" if src_img else "t2v"
    if intent in ("edit", "i2i", "upscale", "i2v") and not src_img:
        return {"ok": False, "intent": intent, "intent_name": INTENT_NAME[intent], "read": read,
                "error": "「%s」需要一张输入图：把图放进 D:\\app\\comfyui\\input\\ 再在话里写上文件名，"
                         "或先用「图片输入」模块选一张" % INTENT_NAME[intent]}

    content = _tidy(mask.rest())
    if intent in ("t2i", "t2v") and not content:
        return {"ok": False, "intent": intent, "intent_name": INTENT_NAME[intent], "read": read,
                "error": "没听出要画什么，把画面描述也写进去（例：画一张雪中小木屋，1024x768，写实）"}

    video = intent in ("i2v", "t2v")
    table, pick, default_size = (H3_SIZES, H3_PICK, "横屏 480p") if video else (SD_SIZES, SD_PICK, "横屏 16:9")
    size = _size_key(slots, pick, table, default_size)

    params = {t: {} for t in CHAIN[intent]}
    if intent == "t2i":
        en = to_english(content)
        params["t2i"] = {"prompt": en or content, "size": size, "count": slots["count"] or 1}
        if slots["negative"]:
            params["t2i"]["negative"] = to_english(slots["negative"]) or slots["negative"]
        if slots["steps"]:
            params["t2i"]["steps"] = slots["steps"]
        if slots["cfg"]:
            params["t2i"]["cfg"] = slots["cfg"]
        if slots["seed"] is not None:
            params["t2i"]["seed"] = slots["seed"]
        if size == CUSTOM:
            params["t2i"].update(width=slots["width"], height=slots["height"])
        read += [["画面", content], ["英文提示词", params["t2i"]["prompt"]]]
    elif intent == "edit":
        en = edit_instruction(content) or content
        params["edit"] = {"prompt": (en + ", " + EDIT_TAIL) if en else EDIT_TAIL}
        if slots["steps"]:
            params["edit"]["steps"] = slots["steps"]
        if slots["seed"] is not None:
            params["edit"]["seed"] = slots["seed"]
        read += [["改什么", content], ["给模型的英文指令", params["edit"]["prompt"]]]
    elif intent == "i2i":
        en = to_english(content) or content
        params["i2i"] = {"prompt": en}
        if slots["steps"]:
            params["i2i"]["steps"] = slots["steps"]
        if slots["seed"] is not None:
            params["i2i"]["seed"] = slots["seed"]
        read += [["画面", content], ["英文提示词", en]]
    elif intent == "upscale":
        params["upscale"] = {"scale": slots["scale"] or 1.5}
        if slots["steps"]:
            params["upscale"]["steps"] = slots["steps"]
        read.append(["放大倍数", "%sx" % params["upscale"]["scale"]])
    else:
        key = "i2v" if intent == "i2v" else "t2v"
        params[key] = {"prompt": content, "size": size,
                       "seconds": slots["seconds"] or 5, "mode": slots["mode"] or "均衡"}
        if slots["audio"] is not None:
            params[key]["audio"] = slots["audio"]
        if slots["seed"] is not None:
            params[key]["seed"] = slots["seed"]
        if slots["steps"]:
            notes.append("H3 的步数由「档位」决定（极速 4 / 均衡 12 / 标准 25 / 高清 32），单独写的步数已忽略")
        if size == CUSTOM:
            params[key].update(width=slots["width"], height=slots["height"])
        if slots["fps"] and slots["fps"] != 24:
            notes.append("H3 固定 24fps，写的 %dfps 已忽略" % slots["fps"])
        read += [["画面", content], ["时长", "%s 秒 / %d 帧" % (params[key]["seconds"],
                                                              seconds_to_length(params[key]["seconds"]))],
                 ["档位", params[key]["mode"] + "（%d 步）" % MODES[params[key]["mode"]]["steps"]]]
    if src_img:
        params["image"] = {"file": src_img}

    if intent in ("t2i", "t2v", "i2v"):
        key = "t2i" if intent == "t2i" else "t2v"
        w, h = _wh(_coerce(MODULE_BY_TYPE[key]["fields"], params.get(key)), table)
        read.insert(1 if read else 0, ["画幅", ("%s · " % size if size != CUSTOM else "自定义 · ") + "%dx%d" % (w, h)])

    mods, i = [], 0
    for t in CHAIN[intent]:
        i += 1
        mods.append({"id": "m%d" % i, "type": t, "params": params.get(t, {})})
    for nm in ("t2i", "i2i", "edit"):
        if nm in params and nm in ("t2i", "i2i", "edit"):
            bad = _unknown_cjk(content)
            if bad:
                notes.append("这些词没进词典、原样留在提示词里：%s（可在 workflow.py 的 WORDS 里补）" % "、".join(bad))
            break
    if slots.get("model") and slots["model"] not in ("", "h3", "minimax", "sdxl", "realvis", "qwen"):
        notes.append("本机只有 SDXL / Qwen-Image 2.1 / MiniMax H3，写的「%s」没有对应模型" % slots["model"])
    if intent == "t2v" and re.search(r"这个视频|这段视频|把视频|视频里", norm):
        if len(content) < 6:
            return {"ok": False, "intent": intent, "intent_name": INTENT_NAME[intent], "read": read,
                    "error": "没看到想改的视频：本机没有「视频输入」模块，把视频里的一帧导出成图片，"
                             "接给「图生视频」就能让它动起来"}

    return {"ok": True, "intent": intent, "intent_name": INTENT_NAME[intent], "modules": mods,
            "links": _autolink(mods), "read": read, "notes": notes, "params": params}
