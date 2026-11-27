from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4


ASSET_KINDS = {
    "character",
    "environment",
    "product",
    "vehicle",
    "equipment",
    "prop",
    "assembly",
    "part",
}
REFERENCE_ROLES = {"appearance", "shape", "material", "detail", "scale", "orthographic", "sketch"}
PROJECT_STATUSES = {"draft", "scripted", "planned", "producing", "complete", "failed"}
ASSET_STATUSES = {
    "brief",
    "referenced",
    "model_queued",
    "modeling",
    "modeled",
    # 拆出来的零件先落地等人工确认：源文件里的对象名（Body1、Solid003 这种）
    # 基本不是人能用的零件名，直接入图谱等于把噪声当知识
    "pending_review",
    "confirmed",
    "views_ready",
    "concept_queued",
    "concept_ready",
    "blocked",
    "failed",
}

# 产物类型。工程产物与概念产物必须分开：concept_view 是模型画出来的效果图，
# 只能当外观参考，永远不能当成几何真值去量尺寸或对齐零件。
ARTIFACT_GEOMETRY_VIEW = "geometry_view"   # Blender 正交六视图：同一几何体、同一尺度
ARTIFACT_RENDER_VIEW = "render_view"       # Blender 效果图渲染：AI 重绘的结构基准
ARTIFACT_SECTION_VIEW = "section_view"     # Blender 剖面渲染：切开一半后的结构基准
ARTIFACT_CONTROL_MAP = "control_map"       # Blender 深度图：ControlNet 的条件图，逐像素对齐几何体
ARTIFACT_CONCEPT_VIEW = "concept_view"     # Qwen-Image 生成的效果图
JOB_STATUSES = {"queued", "running", "succeeded", "blocked", "failed", "cancelled"}


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def new_id(prefix: str) -> str:
    return "%s_%s" % (prefix, uuid4().hex[:12])


@dataclass
class IntentResolution:
    source_text: str
    meaning: str
    visible_evidence: list[str] = field(default_factory=list)
    shot_treatment: str = ""
    confidence: float = 1.0
    needs_confirmation: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {
            "source_text": self.source_text,
            "meaning": self.meaning,
            "visible_evidence": self.visible_evidence,
            "shot_treatment": self.shot_treatment,
            "confidence": self.confidence,
            "needs_confirmation": self.needs_confirmation,
        }


@dataclass
class Shot:
    id: str
    number: int
    title: str
    duration_seconds: float
    action: str
    scene: str = ""
    composition: str = ""
    sound: str = ""
    dialogue: str = ""
    shot_size: str = "中景"
    camera: str = "固定镜头"
    visual_prompt: str = ""
    asset_ids: list[str] = field(default_factory=list)
    abstract_resolutions: list[IntentResolution] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "number": self.number,
            "title": self.title,
            "duration_seconds": self.duration_seconds,
            "action": self.action,
            "scene": self.scene,
            "composition": self.composition,
            "sound": self.sound,
            "dialogue": self.dialogue,
            "shot_size": self.shot_size,
            "camera": self.camera,
            "visual_prompt": self.visual_prompt,
            "asset_ids": self.asset_ids,
            "abstract_resolutions": [item.to_dict() for item in self.abstract_resolutions],
        }


@dataclass
class ReferenceImage:
    id: str
    role: str
    original_name: str
    stored_path: str
    mime_type: str
    sha256: str
    created_at: str = field(default_factory=utc_now)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "role": self.role,
            "original_name": self.original_name,
            "stored_path": self.stored_path,
            "url": "/media/" + self.stored_path.replace("\\", "/"),
            "mime_type": self.mime_type,
            "sha256": self.sha256,
            "created_at": self.created_at,
        }


@dataclass
class Artifact:
    id: str
    kind: str
    stored_path: str
    job_id: str = ""
    metadata: dict[str, Any] = field(default_factory=dict)
    created_at: str = field(default_factory=utc_now)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "kind": self.kind,
            "stored_path": self.stored_path,
            "url": "/media/" + self.stored_path.replace("\\", "/"),
            "job_id": self.job_id,
            "metadata": self.metadata,
            "created_at": self.created_at,
        }


@dataclass
class Asset:
    id: str
    project_id: str
    kind: str
    name: str
    description: str
    build_brief: str = ""
    status: str = "brief"
    source_kind: str = "planned"
    parent_asset_id: str = ""
    references: list[ReferenceImage] = field(default_factory=list)
    artifacts: list[Artifact] = field(default_factory=list)
    metadata: dict[str, Any] = field(default_factory=dict)
    created_at: str = field(default_factory=utc_now)
    updated_at: str = field(default_factory=utc_now)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "project_id": self.project_id,
            "kind": self.kind,
            "name": self.name,
            "description": self.description,
            "build_brief": self.build_brief,
            "status": self.status,
            "source_kind": self.source_kind,
            "parent_asset_id": self.parent_asset_id or None,
            "references": [item.to_dict() for item in self.references],
            "artifacts": [item.to_dict() for item in self.artifacts],
            "metadata": self.metadata,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }


@dataclass
class Project:
    id: str
    name: str
    idea: str
    script: str = ""
    status: str = "draft"
    planner_mode: str = ""
    revision: int = 0
    shots: list[Shot] = field(default_factory=list)
    assets: list[Asset] = field(default_factory=list)
    created_at: str = field(default_factory=utc_now)
    updated_at: str = field(default_factory=utc_now)

    def to_dict(self, include_detail: bool = True) -> dict[str, Any]:
        data = {
            "id": self.id,
            "name": self.name,
            "idea": self.idea,
            "script": self.script,
            "status": self.status,
            "planner_mode": self.planner_mode,
            "revision": self.revision,
            "shot_count": len(self.shots),
            "asset_count": len(self.assets),
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }
        if include_detail:
            data["shots"] = [item.to_dict() for item in self.shots]
            data["assets"] = [item.to_dict() for item in self.assets]
        return data


@dataclass
class Job:
    id: str
    project_id: str
    kind: str
    asset_id: str = ""
    status: str = "queued"
    stage: str = "等待执行"
    progress: int = 0
    input: dict[str, Any] = field(default_factory=dict)
    output: dict[str, Any] = field(default_factory=dict)
    error: str = ""
    created_at: str = field(default_factory=utc_now)
    updated_at: str = field(default_factory=utc_now)

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "project_id": self.project_id,
            "asset_id": self.asset_id or None,
            "kind": self.kind,
            "status": self.status,
            "stage": self.stage,
            "progress": self.progress,
            "input": self.input,
            "output": self.output,
            "error": self.error,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }


class StudioError(Exception):
    code = "studio_error"


class NotFoundError(StudioError):
    code = "not_found"


class ValidationError(StudioError):
    code = "validation_error"


class CapabilityError(StudioError):
    code = "capability_unavailable"


class PlanningError(StudioError):
    code = "planning_error"
