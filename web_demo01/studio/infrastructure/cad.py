from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

from ..domain import CapabilityError
from .blender import BlenderCliAutomation


class FreeCadAutomation:
    def __init__(self, executable: str = "", timeout: int = 1800):
        self.executable = self._find_executable(executable)
        self.timeout = timeout
        self.worker = Path(__file__).resolve().parents[1] / "workers" / "freecad_worker.py"

    @staticmethod
    def _find_executable(configured: str) -> Path | None:
        candidates = []
        if configured:
            candidates.append(Path(configured))
        for name in ("FreeCADCmd", "FreeCADCmd.exe", "freecadcmd"):
            found = shutil.which(name)
            if found:
                candidates.append(Path(found))
        program_files = Path(os.environ.get("ProgramFiles", "C:/Program Files"))
        candidates.extend(sorted(program_files.glob("FreeCAD */bin/FreeCADCmd.exe"), reverse=True))
        for path in candidates:
            if path.is_file():
                return path.resolve()
        return None

    def capability(self) -> dict:
        return {
            "available": bool(self.executable),
            "executable": str(self.executable) if self.executable else "",
            "detail": "FreeCAD STEP 适配器已就绪" if self.executable else "未找到 FreeCADCmd；STEP/STP 将保留文件但暂停拆件",
            "formats": ["step", "stp"],
        }

    def decompose(self, source: Path, output_dir: Path) -> list[dict]:
        if not self.executable:
            raise CapabilityError("STEP/STP 拆件需要 FreeCADCmd；安装 FreeCAD 后设置 STUDIO_FREECAD_EXE")
        output_dir.mkdir(parents=True, exist_ok=True)
        result_path = output_dir / "freecad_result.json"
        command = [str(self.executable), str(self.worker), str(source.resolve()), str(output_dir.resolve()), str(result_path.resolve())]
        flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        completed = subprocess.run(command, capture_output=True, text=True, timeout=self.timeout, creationflags=flags)
        (output_dir / "freecad.log").write_text((completed.stdout or "") + "\n" + (completed.stderr or ""), encoding="utf-8")
        if completed.returncode or not result_path.is_file():
            tail = ((completed.stderr or completed.stdout or "FreeCAD 未返回结果").strip())[-1500:]
            raise RuntimeError("FreeCAD 拆件失败：" + tail)
        result = json.loads(result_path.read_text(encoding="utf-8"))
        if not result.get("ok"):
            raise RuntimeError("FreeCAD 拆件失败：" + str(result.get("error") or "未知错误"))
        return result.get("parts", [])


class MaxConversionAutomation:
    def __init__(self, converter: str = "", timeout: int = 3600):
        self.converter = Path(converter).resolve() if converter and Path(converter).is_file() else None
        self.timeout = timeout

    def capability(self) -> dict:
        return {
            "available": bool(self.converter),
            "executable": str(self.converter) if self.converter else "",
            "detail": "3ds Max 转换 worker 已配置" if self.converter else "未配置持证 3ds Max 转换 worker；.max 不能由 Blender 直接读取",
            "formats": ["max"],
        }

    def convert(self, source: Path, output_dir: Path) -> Path:
        if not self.converter:
            raise CapabilityError(".max 是专有格式；请配置 STUDIO_MAX_CONVERTER 指向本机 3ds Max 转换 worker")
        output_dir.mkdir(parents=True, exist_ok=True)
        target = output_dir / "converted.glb"
        flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        completed = subprocess.run(
            [str(self.converter), str(source.resolve()), str(target.resolve())],
            capture_output=True, text=True, timeout=self.timeout, creationflags=flags,
        )
        (output_dir / "max_converter.log").write_text((completed.stdout or "") + "\n" + (completed.stderr or ""), encoding="utf-8")
        if completed.returncode or not target.is_file():
            tail = ((completed.stderr or completed.stdout or "转换器未生成 GLB").strip())[-1500:]
            raise RuntimeError(".max 转换失败：" + tail)
        return target


class CadImportRouter:
    BLENDER_FORMATS = {".blend", ".glb", ".fbx", ".obj", ".stl"}

    def __init__(self, blender: BlenderCliAutomation, freecad: FreeCadAutomation, max_converter: MaxConversionAutomation):
        self.blender = blender
        self.freecad = freecad
        self.max_converter = max_converter

    def capability(self) -> dict:
        return {
            "step": self.freecad.capability(),
            "max": self.max_converter.capability(),
            "neutral_3d": self.blender.capability(),
            "canonical_format": "GLB + manifest.json + parts/*.glb",
        }

    def can_handle(self, suffix: str) -> bool:
        suffix = suffix.lower()
        if suffix in {".step", ".stp"}:
            return bool(self.freecad.executable)
        if suffix == ".max":
            return bool(self.max_converter.converter and self.blender.executable)
        return suffix in self.BLENDER_FORMATS and bool(self.blender.executable)

    def decompose(self, source: Path, output_dir: Path) -> list[dict]:
        suffix = source.suffix.lower()
        if suffix in {".step", ".stp"}:
            return self.freecad.decompose(source, output_dir)
        if suffix == ".max":
            converted = self.max_converter.convert(source, output_dir / "conversion")
            return self.blender.split_scene(converted, output_dir / "parts")
        if suffix in self.BLENDER_FORMATS:
            return self.blender.split_scene(source, output_dir / "parts")
        if suffix == ".3ds":
            raise CapabilityError("旧 .3ds 与 .max 不同；当前可信 worker 尚未启用 .3ds 导入，请先转换为 GLB/FBX")
        raise CapabilityError("不支持的三维格式：" + suffix)
