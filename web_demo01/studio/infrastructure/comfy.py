from __future__ import annotations

import json
import shutil
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from ..domain import CapabilityError


# 本机 ComfyUI 上唯一可用的图生图模型。RealVisXL 只能文生图，
# 参考图驱动的编辑只有 Qwen-Image 2.1 这一条路（7B MMDiT + Qwen3-VL 文本塔，中文指令可直接用）。
QWEN21 = {
    "unet": "qwen_image_2.1_int8_convrot.safetensors",
    "clip": "qwen3vl_8b_int8_convrot.safetensors",
    "vae": "qwen_image_2.1_vae_bf16.safetensors",
}

# ControlNet：Qwen-Image 2.1 的 Fun ControlNet 走 ModelPatchLoader（放 models/model_patches/），
# 由 QwenImageDiffsynthControlnet 按 block 注入跳连 —— 不是标准 ControlNetLoader 那条通道。
# 用 int8_convrot 量化版：bf16 版 7GB，和 6.9GB 的 unet 一起会把 16GB 显存压满，采样慢到推不动。
CONTROLNET_FILE = "qwen_image_2.1_fun_controlnet_union_int8_convrot.safetensors"

# 参考图的归一化边长。Qwen-Image 会按「面积 = resolution²」等比缩放参考图，
# 输出的 latent 尺寸跟着参考图走，所以这个值同时决定了成图分辨率：
# 512 → 512×512，1024 → 1024×1024。导演台那边压到 512 是因为一次要喂 7 张参考图，
# 这里一张，用得起大档。
REF_RESOLUTION = 1024

POLL_SECONDS = 2.0

# 本机 ComfyUI 不能走系统代理：机器上配了代理时，urlopen 会先连代理，
# 「探测 8188 在不在」这种请求就要多等一两秒。生成/轮询同样走这个 opener。
_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _port_open(url: str, timeout: float = 0.15) -> bool:
    """先看端口在不在，再发 HTTP。

    8188 没监听时，这里不是立刻 RST 而是把 SYN 丢掉，连接要等两秒才超时。
    能力探测每个请求都要问一遍，两秒就是这么来的。远程地址给 1 秒，别误判。
    """
    parsed = urllib.parse.urlparse(url)
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    wait = timeout if host in ("localhost", "127.0.0.1", "::1") else 1.0
    try:
        with socket.create_connection((host, port), timeout=wait):
            return True
    except OSError:
        return False


class ComfyImageGenerator:
    """把一张图交给本机 ComfyUI 的 Qwen-Image 2.1 做图生图重绘。

    分工刻意切得很窄：提示词由调用方给定（Studio 没有可用的本地对话模型，
    不假装能生成指令），这里只负责把图送进 ComfyUI、等结果、把产物搬回作业目录。
    """

    def __init__(self, base_url: str = "http://127.0.0.1:8188", comfy_root: Path | None = None, timeout: int = 2400):
        self.base_url = base_url.rstrip("/")
        root = Path(comfy_root) if comfy_root else Path(__file__).resolve().parents[3]
        self.root = root
        self.input_dir = root / "input"
        self.output_dir = root / "output"
        self.patch_dir = root / "models" / "model_patches"
        self.timeout = timeout

    def available(self) -> tuple[bool, str]:
        if not _port_open(self.base_url):
            return False, "ComfyUI 不可用：%s 没有监听" % self.base_url
        try:
            stats = self._get_json("/system_stats", 4)
        except Exception as exc:
            return False, "ComfyUI 不可用：%s" % exc
        version = str(((stats.get("system") or {}).get("comfyui_version")) or "未知")
        return True, "ComfyUI %s 在线，图生图走 Qwen-Image 2.1" % version

    def controlnet_available(self) -> tuple[bool, str]:
        path = self.patch_dir / CONTROLNET_FILE
        if path.is_file():
            return True, "ControlNet 已就位"
        return False, "未找到 ControlNet %s；模型生图会退化成「参考着画」" % CONTROLNET_FILE

    def capability(self) -> dict:
        ok, detail = self.available()
        control_ok, control_detail = self.controlnet_available()
        return {
            "available": ok,
            "detail": detail,
            "endpoint": self.base_url,
            "model": "Qwen-Image 2.1（图生图 / 图像编辑）",
            "models": dict(QWEN21),
            "controlnet": {"available": control_ok, "name": CONTROLNET_FILE, "detail": control_detail},
        }

    def restyle(
        self,
        source: Path,
        prompt: str,
        output_dir: Path,
        steps: int = 20,
        seed: int = 0,
        prefix: str = "studio_restyle",
        resolution: int = REF_RESOLUTION,
        control_image: Path | None = None,
        control_strength: float = 1.0,
    ) -> list[Path]:
        ok, detail = self.available()
        if not ok:
            raise CapabilityError(detail)
        source = Path(source)
        if not source.is_file():
            raise RuntimeError("源图不存在：%s" % source)
        instruction = str(prompt or "").strip()
        if not instruction:
            raise RuntimeError("缺少重绘指令")

        output_dir = Path(output_dir)
        output_dir.mkdir(parents=True, exist_ok=True)
        self.input_dir.mkdir(parents=True, exist_ok=True)

        uploaded: list[Path] = []
        try:
            source_name = self._stage(source, uploaded)
            control_name = ""
            if control_image is not None:
                control_ok, control_detail = self.controlnet_available()
                if not control_ok:
                    raise CapabilityError(control_detail)
                control_name = self._stage(Path(control_image), uploaded)
            graph = self._build_graph(
                source_name, instruction, steps, seed, prefix, resolution, control_name, control_strength,
            )
            prompt_id = self._submit(graph)
            entry = self._wait(prompt_id)
            return self._collect(entry, prompt_id, output_dir)
        finally:
            for path in uploaded:
                path.unlink(missing_ok=True)

    def _stage(self, source: Path, uploaded: list[Path]) -> str:
        """把图搬进 ComfyUI 的 input/：它的 LoadImage 只认那里的相对路径，跑完要删掉。"""
        if not source.is_file():
            raise RuntimeError("图片不存在：%s" % source)
        name = "studio_" + uuid.uuid4().hex[:12] + source.suffix.lower()
        target = self.input_dir / name
        shutil.copyfile(source, target)
        uploaded.append(target)
        return name

    # ---- ComfyUI 交互 ----

    def _build_graph(
        self,
        image_name: str,
        prompt: str,
        steps: int,
        seed: int,
        prefix: str,
        resolution: int,
        control_name: str = "",
        control_strength: float = 1.0,
    ) -> dict:
        safe_prefix = "".join(ch for ch in str(prefix) if ch.isalnum() or ch in "_-")[:64] or "studio_restyle"
        # 归到 32 的倍数：Qwen-Image 的 patch 是 16，尺寸不是 32 倍数时它自己会裁，裁的哪边不可控
        safe_res = max(256, min(2048, int(resolution)))
        safe_res = safe_res - (safe_res % 32)
        graph = {
            "1": {"class_type": "UNETLoader", "inputs": {"unet_name": QWEN21["unet"], "weight_dtype": "default"}},
            "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": QWEN21["clip"], "type": "qwen_image", "device": "default"}},
            "3": {"class_type": "VAELoader", "inputs": {"vae_name": QWEN21["vae"]}},
            "4": {"class_type": "QwenImage21Cache", "inputs": {"model": ["1", 0], "device": "auto", "dtype": "default"}},
            "6": {"class_type": "LoadImage", "inputs": {"image": image_name}},
            "5": {
                "class_type": "TextEncodeQwenImage21",
                "inputs": {
                    "clip": ["2", 0], "prompt": prompt, "negative_prompt": "", "vae": ["3", 0],
                    "resolution": safe_res, "images.image_1": ["6", 0],
                },
            },
            "7": {
                "class_type": "KSampler",
                "inputs": {
                    "model": ["4", 0], "seed": int(seed) or 0, "steps": max(4, min(60, int(steps))), "cfg": 1.0,
                    "sampler_name": "euler", "scheduler": "simple",
                    "positive": ["5", 0], "negative": ["5", 1], "latent_image": ["5", 2], "denoise": 1.0,
                },
            },
            "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}},
            "10": {"class_type": "SaveImage", "inputs": {"images": ["8", 0], "filename_prefix": safe_prefix}},
        }
        if control_name:
            # Qwen-Image 2.1 的控制网通道：ModelPatchLoader 读补丁 → QwenImageDiffsynthControlnet
            # 把跳连按 block 注进采样模型 → 采样器改用这个打过补丁的模型。
            graph["11"] = {"class_type": "ModelPatchLoader", "inputs": {"name": CONTROLNET_FILE}}
            graph["12"] = {"class_type": "LoadImage", "inputs": {"image": control_name}}
            graph["13"] = {"class_type": "QwenImageDiffsynthControlnet", "inputs": {
                "model": ["4", 0], "model_patch": ["11", 0], "vae": ["3", 0],
                "image": ["12", 0], "strength": max(-10.0, min(10.0, float(control_strength))),
            }}
            graph["7"]["inputs"]["model"] = ["13", 0]
        return graph

    def _submit(self, graph: dict) -> str:
        payload = {"prompt": graph, "client_id": "studio-" + uuid.uuid4().hex[:8]}
        try:
            data = self._post_json("/prompt", payload, 30)
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:1200]
            raise RuntimeError("ComfyUI 拒绝了这个工作流：%s" % detail) from exc
        errors = data.get("node_errors") or {}
        if errors:
            raise RuntimeError("ComfyUI 节点校验失败：%s" % json.dumps(errors, ensure_ascii=False)[:1200])
        prompt_id = str(data.get("prompt_id") or "")
        if not prompt_id:
            raise RuntimeError("ComfyUI 没有返回任务号")
        return prompt_id

    def _wait(self, prompt_id: str) -> dict:
        deadline = time.time() + self.timeout
        while time.time() < deadline:
            history = self._get_json("/history/" + prompt_id, 30)
            entry = history.get(prompt_id)
            if entry:
                status = ((entry.get("status") or {}).get("status_str")) or ""
                if status == "error":
                    raise RuntimeError("ComfyUI 执行失败：%s" % json.dumps(entry.get("status"), ensure_ascii=False)[:1200])
                return entry
            time.sleep(POLL_SECONDS)
        raise RuntimeError("等待 ComfyUI 出图超时（%d 秒）" % self.timeout)

    def _collect(self, entry: dict, prompt_id: str, output_dir: Path) -> list[Path]:
        results = []
        outputs = entry.get("outputs") or {}
        for node_id in sorted(outputs, key=lambda value: (len(value), value)):
            for image in (outputs[node_id] or {}).get("images") or []:
                filename = str(image.get("filename") or "")
                if not filename:
                    continue
                target = output_dir / ("%s_%03d_%s" % (prompt_id[:8], len(results) + 1, filename))
                self._download(image, target)
                results.append(target)
        if not results:
            raise RuntimeError("ComfyUI 跑完了但没有产出图片")
        return results

    def _download(self, image: dict, target: Path) -> None:
        query = urllib.parse.urlencode({
            "filename": str(image.get("filename") or ""),
            "subfolder": str(image.get("subfolder") or ""),
            "type": str(image.get("type") or "output"),
        })
        request = urllib.request.Request(self.base_url + "/view?" + query, method="GET")
        with urllib.request.urlopen(request, timeout=120) as response:
            payload = response.read()
        if not payload:
            raise RuntimeError("ComfyUI 返回了空图片：%s" % image.get("filename"))
        target.write_bytes(payload)

    def _post_json(self, path: str, payload: dict, timeout: int) -> dict:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            self.base_url + path, data=body, headers={"Content-Type": "application/json"}, method="POST",
        )
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))

    def _get_json(self, path: str, timeout: int) -> dict:
        request = urllib.request.Request(self.base_url + path, method="GET")
        with _LOCAL_OPENER.open(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8"))
