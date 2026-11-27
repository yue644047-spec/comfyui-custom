"""Studio 的资产 → 与导演台共用的全局素材库。

为什么要共库：库的 id 是「类型 + 名字」的哈希，检索靠名字与标签。两边各存一份的话，
同一个「六轴机械臂」在导演台和 Studio 里会是两条互不相识的记录，跨项目复用就断了，
而复用本来就是跨项目才有意义。

权威是本地文件（asset_library.json 条目 + assets_tags.json 标签 + assets/ 下的图），
MySQL / Neo4j 只是加速检索 —— 它们不在线时入库与检索照样工作。

标签完全由规则生成（名字 + 类型 + 描述分词），不调任何模型：本机没有可用的文本模型，
而且标注这件事不该依赖外网。
"""

from __future__ import annotations

import json
import os
import re
import shutil
import time
from pathlib import Path

from ..domain import ValidationError
from ..filelock import FileLock


# 库里的实体类型只有三档（导演台 ASSET_SPECS 就是这个划分）。
# Studio 的类型更细，入库时按这张表归一：不归一的话同一台设备会有两个类型，检索时对不上。
KIND_TO_LIBRARY = {
    "character": "character",
    "environment": "scene",
    "equipment": "equipment",
    "product": "equipment",
    "vehicle": "equipment",
    "prop": "equipment",
    "assembly": "equipment",
    "part": "equipment",
}

KIND_LABELS = {"character": "角色", "scene": "场景", "equipment": "设备"}

# 反向映射：从库里复用一条资产时，把库的三档类型折回 Studio 的细分类型
LIBRARY_TO_KIND = {"character": "character", "scene": "environment", "equipment": "equipment"}

_WORD_SPLIT = re.compile(r"[,，、；;。.：:！!？?（）()\[\]【】\s]+")


def entity_id(kind: str, name: str) -> str:
    """与导演台同一个算法。两边算出同一个 id，同一台设备才不会在库里存成两条。"""
    h = 0
    for ch in (kind + "|" + name):
        h = (h * 131 + ord(ch)) % 1000000007
    return "e%08x" % h


def keywords(text: str, limit: int = 12) -> list[str]:
    """描述 → 关键词。jieba 不在就按标点切短语，别把整段描述塞成一个节点。"""
    raw = str(text or "").strip()
    if not raw:
        return []
    try:
        import jieba
        words = jieba.lcut(raw)
    except Exception:
        words = _WORD_SPLIT.split(raw)
    out: list[str] = []
    for word in words:
        word = str(word).strip()
        if len(word) < 2 or word in out:
            continue
        out.append(word)
    return out[:limit]


def tags_for(name: str, kind: str, description: str) -> list[str]:
    """自动标签。名字那条最有用：以后写到「机械臂」，检索就是沿名字命中这条。"""
    library_kind = KIND_TO_LIBRARY.get(str(kind or ""), "equipment")
    words = [str(name or "").strip(), KIND_LABELS.get(library_kind, "资产")]
    words += keywords(description)
    out: list[str] = []
    for word in words:
        if word and word not in out:
            out.append(word)
    return out


class LocalAssetLibrary:
    def __init__(self, assets_dir: Path, library_file: Path, tags_file: Path):
        self.assets_dir = Path(assets_dir)
        self.library_file = Path(library_file)
        self.tags_file = Path(tags_file)
        self.lock = FileLock(self.library_file)
        self.assets_dir.mkdir(parents=True, exist_ok=True)

    # ---- 读 ----

    def load(self) -> list[dict]:
        try:
            data = json.loads(self.library_file.read_text(encoding="utf-8"))
        except Exception:
            return []
        return [row for row in data if isinstance(row, dict)] if isinstance(data, list) else []

    def find(self, name: str, kind: str = "") -> dict | None:
        """按名字精确命中：这就是「下次复用」的入口。"""
        target = str(name or "").strip().lower()
        if not target:
            return None
        for row in self.load():
            if str(row.get("name") or "").strip().lower() == target:
                return row
            if target in [str(a).strip().lower() for a in (row.get("aliases") or [])]:
                return row
        if kind:
            eid = entity_id(KIND_TO_LIBRARY.get(kind, "equipment"), str(name or "").strip())
            for row in self.load():
                if row.get("id") == eid:
                    return row
        return None

    def search(self, query: str, limit: int = 30) -> list[dict]:
        text = str(query or "").strip().lower()
        rows = self.load()
        if not text:
            return rows[:limit]
        hits = []
        for row in rows:
            haystack = " ".join([
                str(row.get("name") or ""),
                str(row.get("description") or ""),
                str(row.get("tags") or ""),
                " ".join(str(a) for a in (row.get("aliases") or [])),
            ]).lower()
            if text in haystack:
                hits.append(row)
        return hits[:limit]

    def resolve(self, rel: str) -> Path | None:
        """库里的相对路径 → 绝对路径。

        两处都可能放图：新条目在 assets/ 下；导演台早期的条目把底图留在 input/frames/ 里。
        只认 assets/ 的话，早期那几条复用时会是空的。
        """
        raw = str(rel or "").replace("\\", "/").lstrip("/")
        if raw.startswith("assets/"):
            base, tail = self.assets_dir, raw[len("assets/"):]
        elif raw.startswith("frames/"):
            base, tail = self.assets_dir.parent / "input" / "frames", raw[len("frames/"):]
        else:
            return None
        root = base.resolve()
        target = (base / tail).resolve()
        try:
            target.relative_to(root)
        except ValueError:
            return None
        return target if target.is_file() else None

    # ---- 写 ----

    def publish(
        self,
        name: str,
        kind: str,
        description: str,
        images: list[tuple[str, Path]],
        model_path: str = "",
    ) -> dict:
        """把一条资产写进库：图复制进 assets/、生成标签、登记条目。

        images 是 [(标签, 图片路径)]，第一张当底图。model_path 只是记下 Studio 侧
        三维文件的相对路径，库本身只收图片，不搬模型。
        """
        name = str(name or "").strip()
        if not name:
            raise ValidationError("资产没有名字，入库之后也没法按名字复用")
        usable = [
            (str(role or ""), str(label or ""), Path(path))
            for role, label, path in images
            if Path(path).is_file()
        ]
        if not usable:
            raise ValidationError("这个资产还没有成图，入库也复用不了；先出效果图或六视图")

        library_kind = KIND_TO_LIBRARY.get(str(kind or ""), "equipment")
        eid = entity_id(library_kind, name)
        stem = "lib_%s_%s" % (library_kind, eid)

        base_rel = ""
        views: dict[str, str] = {}
        copied: list[str] = []
        for index, (role, label, source) in enumerate(usable):
            suffix = source.suffix.lower() or ".png"
            # views 的键用角色名（front/back/...），和导演台的视图结构对齐，
            # 复用时才能按「给我一张前视图」取到对应的那张
            key = _safe(role or label, index)
            filename = stem + suffix if index == 0 else "%s_%s%s" % (stem, key, suffix)
            target = self.assets_dir / filename
            shutil.copyfile(source, target)
            rel = "assets/" + filename
            copied.append(rel)
            if index == 0:
                base_rel = rel
            else:
                views[key] = rel

        tags = tags_for(name, library_kind, description)
        tag_text = ",".join(tags)
        row = {
            "id": eid,
            "kind": library_kind,
            "name": name,
            "description": str(description or "").strip(),
            "file": base_rel,
            "views": views,
            "tags": tag_text,
            "images": copied,
            "source": "studio",
            "updated": time.strftime("%Y-%m-%d %H:%M:%S"),
        }
        if model_path:
            row["studio_model"] = str(model_path)

        with self.lock:
            existing = next((x for x in self.load() if x.get("id") == eid), None)
            if existing:
                # 别名与旧的图并起来：入库第二次不该把第一次的成果冲掉
                row["aliases"] = sorted({*(existing.get("aliases") or []), *(row.get("aliases") or [])})
                merged = {**existing, **row}
                merged["views"] = {**(existing.get("views") or {}), **views}
                merged["images"] = sorted({*(existing.get("images") or []), *copied})
                row = merged
            else:
                row["aliases"] = sorted(row.get("aliases") or [])
            items = [x for x in self.load() if x.get("id") != eid]
            items.append(row)
            self._save_library(items)
            self._save_tags(copied, tag_text)
        return row

    # ---- 内部 ----

    def _save_library(self, items: list[dict]) -> None:
        tmp = self.library_file.with_name(self.library_file.name + ".tmp")
        tmp.write_text(json.dumps(items, ensure_ascii=False, indent=1), encoding="utf-8")
        os.replace(str(tmp), str(self.library_file))

    def _save_tags(self, rels: list[str], tag_text: str) -> None:
        # 导演台的 assets_tags.json 用 basename 当键，这里保持一致，否则检索读不到
        try:
            data = json.loads(self.tags_file.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                data = {}
        except Exception:
            data = {}
        for rel in rels:
            data[os.path.basename(rel)] = tag_text
        tmp = self.tags_file.with_name(self.tags_file.name + ".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(str(tmp), str(self.tags_file))


def _safe(label: str, index: int) -> str:
    clean = re.sub(r"[^0-9A-Za-z_-]+", "_", str(label or "")).strip("_")
    return clean[:32] or ("view_%02d" % index)
