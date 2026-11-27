from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

from ..domain import CapabilityError


class BlenderCliAutomation:
    def __init__(self, executable: str = "", timeout: int = 1800):
        self.executable = self._find_executable(executable)
        self.timeout = timeout
        self.worker = Path(__file__).resolve().parents[1] / "workers" / "blender_worker.py"

    @staticmethod
    def _find_executable(configured: str) -> Path | None:
        candidates = []
        if configured:
            candidates.append(Path(configured))
        found = shutil.which("blender")
        if found:
            candidates.append(Path(found))
        program_files = Path(os.environ.get("ProgramFiles", "C:/Program Files"))
        candidates.extend(sorted(program_files.glob("Blender Foundation/Blender */blender.exe"), reverse=True))
        candidates.extend(sorted(Path("D:/app/blender").glob("blender-*/blender.exe"), reverse=True))
        for path in candidates:
            if path.is_file():
                return path.resolve()
        return None

    def capability(self) -> dict:
        return {
            "available": bool(self.executable),
            "executable": str(self.executable) if self.executable else "",
            "detail": "Blender 可执行文件已找到" if self.executable else "未找到 Blender；安装后设置 STUDIO_BLENDER_EXE",
            "operations": ["procedural_blockout", "render_six_views", "split_scene"],
            "input_formats": ["blend", "glb", "fbx", "obj", "stl"],
        }

    def build_from_plan(self, plan: dict, output_dir: Path) -> dict[str, Path]:
        result = self._run({"operation": "model", "plan": plan}, output_dir)
        return {key: Path(value) for key, value in result.get("files", {}).items()}

    def render_six_views(self, source: Path, output_dir: Path) -> dict[str, Path]:
        result = self._run({"operation": "render", "source": str(source.resolve())}, output_dir)
        return {key: Path(value) for key, value in result.get("views", {}).items()}

    def render_beauty(self, source: Path, output_dir: Path) -> dict[str, Path]:
        result = self._run({"operation": "beauty", "source": str(source.resolve())}, output_dir)
        return {key: Path(value) for key, value in result.get("views", {}).items()}

    def render_section(self, source: Path, output_dir: Path) -> dict[str, Path]:
        """剖面静帧：切掉朝向相机的一半，出外观图与同机位深度图。"""
        result = self._run({"operation": "section", "source": str(source.resolve())}, output_dir)
        return {key: Path(value) for key, value in result.get("views", {}).items()}

    def split_scene(self, source: Path, output_dir: Path) -> list[dict]:
        result = self._run({"operation": "split", "source": str(source.resolve())}, output_dir)
        return result.get("parts", [])

    def _run(self, payload: dict, output_dir: Path) -> dict:
        if not self.executable:
            raise CapabilityError("未找到 Blender；安装后设置 STUDIO_BLENDER_EXE")
        output_dir.mkdir(parents=True, exist_ok=True)
        result_path = output_dir / "result.json"
        manifest = dict(payload)
        manifest.update({"output_dir": str(output_dir.resolve()), "result_path": str(result_path.resolve())})
        manifest_path = output_dir / "manifest.json"
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        command = [str(self.executable), "--background", "--factory-startup", "--disable-autoexec",
                   "--python-exit-code", "1", "--python", str(self.worker), "--", str(manifest_path)]
        flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        completed = subprocess.run(command, capture_output=True, text=True, timeout=self.timeout, creationflags=flags)
        (output_dir / "blender.log").write_text((completed.stdout or "") + "\n" + (completed.stderr or ""), encoding="utf-8")
        if completed.returncode or not result_path.is_file():
            tail = ((completed.stderr or completed.stdout or "Blender 未返回结果").strip())[-1500:]
            raise RuntimeError("Blender 作业失败：" + tail)
        result = json.loads(result_path.read_text(encoding="utf-8"))
        if not result.get("ok"):
            raise RuntimeError("Blender 作业失败：" + str(result.get("error") or "未知错误"))
        return result
