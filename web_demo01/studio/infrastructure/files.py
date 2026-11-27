from __future__ import annotations

import hashlib
import os
import re
from pathlib import Path
from typing import BinaryIO

from ..domain import ValidationError, new_id


IMAGE_LIMIT = 32 * 1024 * 1024
IMPORT_LIMIT = 2 * 1024 * 1024 * 1024
IMPORT_EXTENSIONS = {".step", ".stp", ".max", ".blend", ".glb", ".fbx", ".obj", ".stl", ".3ds"}


def _safe_component(value: str, fallback: str) -> str:
    value = Path(value or "").name
    stem = re.sub(r"[^0-9A-Za-z._-]+", "_", value).strip("._")
    return stem[:96] or fallback


def _image_type(header: bytes) -> tuple[str, str] | None:
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png", "image/png"
    if header.startswith(b"\xff\xd8\xff"):
        return ".jpg", "image/jpeg"
    if len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        return ".webp", "image/webp"
    return None


def _matches_import_type(suffix: str, header: bytes, size: int) -> bool:
    stripped = header.lstrip()
    if suffix in {".step", ".stp"}:
        return stripped.startswith(b"ISO-10303-21;")
    if suffix == ".max":
        return header.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")
    if suffix == ".blend":
        return header.startswith(b"BLENDER")
    if suffix == ".glb":
        return (
            len(header) >= 12
            and header[:4] == b"glTF"
            and int.from_bytes(header[4:8], "little") in {1, 2}
            and int.from_bytes(header[8:12], "little") == size
        )
    if suffix == ".fbx":
        return header.startswith(b"Kaydara FBX Binary  \x00\x1a\x00") or stripped.startswith(b"; FBX")
    if suffix == ".3ds":
        return len(header) >= 6 and header[:2] == b"MM" and 6 <= int.from_bytes(header[2:6], "little") <= size
    if suffix == ".stl":
        if stripped[:5].lower() == b"solid":
            return True
        if len(header) >= 84:
            triangle_count = int.from_bytes(header[80:84], "little")
            return size == 84 + triangle_count * 50
        return False
    if suffix == ".obj":
        text = header.decode("utf-8", errors="ignore")
        return any(
            line.lstrip().startswith(("v ", "vn ", "vt ", "f ", "o ", "g ", "s ", "mtllib ", "usemtl "))
            for line in text.splitlines()
        )
    return False


class LocalFileStore:
    def __init__(self, root: Path):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def save_image(self, stream: BinaryIO, size: int, original_name: str, project_id: str, asset_id: str) -> tuple[str, str, str]:
        if size <= 0:
            raise ValidationError("参考图是空文件")
        if size > IMAGE_LIMIT:
            raise ValidationError("单张参考图不能超过 32 MB")
        header = stream.read(min(32, size))
        detected = _image_type(header)
        if not detected:
            raise ValidationError("参考图只支持 PNG、JPEG 或 WebP")
        suffix, mime_type = detected
        folder = self.root / "projects" / _safe_component(project_id, "project") / "assets" / _safe_component(asset_id, "asset") / "references"
        folder.mkdir(parents=True, exist_ok=True)
        target = folder / (new_id("ref") + suffix)
        digest = hashlib.sha256()
        written = 0
        with open(target, "xb") as out:
            out.write(header)
            digest.update(header)
            written += len(header)
            while written < size:
                chunk = stream.read(min(1024 * 1024, size - written))
                if not chunk:
                    break
                out.write(chunk)
                digest.update(chunk)
                written += len(chunk)
        if written != size:
            target.unlink(missing_ok=True)
            raise ValidationError("参考图上传不完整")
        return self.relative(target), mime_type, digest.hexdigest()

    def save_import(self, stream: BinaryIO, size: int, original_name: str, project_id: str) -> tuple[str, str]:
        if size <= 0:
            raise ValidationError("白模文件是空文件")
        if size > IMPORT_LIMIT:
            raise ValidationError("白模文件不能超过 2 GB")
        safe_name = _safe_component(original_name, "model")
        suffix = Path(safe_name).suffix.lower()
        if suffix not in IMPORT_EXTENSIONS:
            raise ValidationError("不支持的白模格式：%s" % (suffix or "无扩展名"))
        header = stream.read(min(4096, size))
        if not _matches_import_type(suffix, header, size):
            raise ValidationError("文件内容与 %s 扩展名不匹配" % suffix)
        folder = self.root / "projects" / _safe_component(project_id, "project") / "imports"
        folder.mkdir(parents=True, exist_ok=True)
        target = folder / (new_id("import") + suffix)
        digest = hashlib.sha256()
        written = len(header)
        with open(target, "xb") as out:
            out.write(header)
            digest.update(header)
            while written < size:
                chunk = stream.read(min(4 * 1024 * 1024, size - written))
                if not chunk:
                    break
                out.write(chunk)
                digest.update(chunk)
                written += len(chunk)
        if written != size:
            target.unlink(missing_ok=True)
            raise ValidationError("白模上传不完整")
        return self.relative(target), digest.hexdigest()

    def resolve(self, stored_path: str) -> Path:
        raw = str(stored_path or "").replace("\\", "/").lstrip("/")
        target = (self.root / raw).resolve()
        try:
            target.relative_to(self.root)
        except ValueError as exc:
            raise ValidationError("文件路径越界") from exc
        return target

    def job_dir(self, job_id: str) -> Path:
        target = self.root / "jobs" / _safe_component(job_id, "job")
        target.mkdir(parents=True, exist_ok=True)
        return target

    def relative(self, path: Path) -> str:
        target = Path(path).resolve()
        try:
            return target.relative_to(self.root).as_posix()
        except ValueError as exc:
            raise ValidationError("产物不在 Studio 数据目录中") from exc

    def delete_if_exists(self, stored_path: str) -> None:
        target = self.resolve(stored_path)
        if target.is_file():
            os.unlink(target)
