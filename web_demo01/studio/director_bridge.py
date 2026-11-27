from __future__ import annotations

import hashlib
import threading
from pathlib import Path
from typing import Any

from .domain import Asset, NotFoundError, Project, ValidationError
from .runtime import StudioRuntime


class DirectorStudioBridge:
    KIND_MAP = {"character": "character", "scene": "environment", "equipment": "equipment"}

    def __init__(self, runtime: StudioRuntime):
        self.runtime = runtime
        self.service = runtime.service
        self.repository = runtime.service.repository
        self._lock = threading.Lock()

    @staticmethod
    def project_id(director_project_id: str) -> str:
        digest = hashlib.sha256(str(director_project_id).encode("utf-8")).hexdigest()[:16]
        return "director_%s" % digest

    @staticmethod
    def asset_id(director_project_id: str, director_asset_id: str) -> str:
        raw = "%s:%s" % (director_project_id, director_asset_id)
        return "asset_%s" % hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]

    def sync(self, director_project_id: str, project_name: str, source_assets: list[dict[str, Any]]) -> dict[str, Any]:
        with self._lock:
            project_id = self.project_id(director_project_id)
            project = self._ensure_project(project_id, project_name)
            existing = {asset.id: asset for asset in project.assets}
            active_ids = set()
            source_by_studio_id = {}
            new_assets = []

            for source in source_assets:
                director_asset_id = str(source.get("id") or "").strip()
                if not director_asset_id:
                    continue
                studio_asset_id = self.asset_id(director_project_id, director_asset_id)
                active_ids.add(studio_asset_id)
                source_by_studio_id[studio_asset_id] = source
                if studio_asset_id in existing:
                    continue
                asset = Asset(
                    id=studio_asset_id,
                    project_id=project_id,
                    kind=self.KIND_MAP.get(str(source.get("kind") or ""), "prop"),
                    name=str(source.get("name") or "未命名资产")[:160],
                    description=str(source.get("description") or "")[:4000],
                    build_brief="按导演台资产描述与参考图制作可编辑白模。",
                    source_kind="director",
                    metadata={
                        "director_project_id": director_project_id,
                        "director_asset_id": director_asset_id,
                        "director_active": True,
                    },
                )
                new_assets.append(asset)

            if new_assets:
                self.repository.add_derived_assets(project_id, new_assets)
                # 新建的资产要重新读一次，才有落盘后的 updated_at 与引用列表
                existing = {asset.id: asset for asset in self.repository.get_project(project_id).assets}

            warnings = []
            for studio_asset_id, source in source_by_studio_id.items():
                # 每资产单独 get_asset 要开一次连接，29 个资产就是两秒多；
                # 项目里的资产上面已经一次读齐了。
                asset = existing.get(studio_asset_id) or self.repository.get_asset(studio_asset_id)
                changed = False
                desired_kind = self.KIND_MAP.get(str(source.get("kind") or ""), "prop")
                desired_name = str(source.get("name") or "未命名资产")[:160]
                desired_description = str(source.get("description") or "")[:4000]
                for field, value in (("kind", desired_kind), ("name", desired_name), ("description", desired_description)):
                    if getattr(asset, field) != value:
                        setattr(asset, field, value)
                        changed = True
                metadata = dict(asset.metadata)
                desired_metadata = {
                    "director_project_id": director_project_id,
                    "director_asset_id": str(source.get("id")),
                    "director_active": True,
                    "director_source_image": str(source.get("file") or ""),
                    "director_concept_views": source.get("views") or {},
                }
                for key, value in desired_metadata.items():
                    if metadata.get(key) != value:
                        metadata[key] = value
                        changed = True
                asset.metadata = metadata
                if changed:
                    asset = self.repository.update_asset(asset)
                asset, asset_warnings = self._sync_references(asset, source.get("references") or [])
                warnings.extend(asset_warnings)

            project = self.repository.get_project(project_id)
            for asset in project.assets:
                if not asset.metadata.get("director_asset_id") or asset.id in active_ids:
                    continue
                if asset.metadata.get("director_active") is not False:
                    asset.metadata["director_active"] = False
                    self.repository.update_asset(asset)

            project = self.repository.get_project(project_id)
            return {
                "project": project.to_dict(),
                "assets": [self._asset_payload(asset) for asset in project.assets if asset.metadata.get("director_active", True)],
                "jobs": [job.to_dict() for job in self.service.list_jobs(project_id, 100)],
                "capabilities": self.service.capabilities(),
                "warnings": warnings,
            }

    def require_asset(self, director_project_id: str, studio_asset_id: str) -> Asset:
        asset = self.repository.get_asset(studio_asset_id)
        if asset.project_id != self.project_id(director_project_id):
            raise ValidationError("资产不属于当前导演台项目")
        return asset

    def _ensure_project(self, project_id: str, project_name: str) -> Project:
        project_name = str(project_name or "导演台项目")[:120]
        try:
            project = self.repository.get_project(project_id)
        except NotFoundError:
            project = self.repository.create_project(Project(
                id=project_id,
                name=project_name,
                idea="",
                status="planned",
                planner_mode="director",
            ))
        if project.name != project_name:
            project = self.repository.update_project_brief(project.id, project.idea, project_name)
        return project

    def _sync_references(self, asset: Asset, references: list[dict[str, Any]]) -> tuple[Asset, list[str]]:
        source_state = dict(asset.metadata.get("director_reference_sources") or {})
        known_hashes = {reference.sha256 for reference in asset.references}
        warnings = []
        state_changed = False
        for source in references:
            path = Path(str(source.get("path") or ""))
            if not path.is_file():
                continue
            stat = path.stat()
            source_key = hashlib.sha256(str(path.resolve()).encode("utf-8")).hexdigest()[:16]
            fingerprint = "%d:%d" % (stat.st_size, stat.st_mtime_ns)
            if source_state.get(source_key) == fingerprint:
                continue
            digest = self._file_sha256(path)
            try:
                if digest not in known_hashes:
                    with open(path, "rb") as stream:
                        asset = self.service.add_reference(
                            asset.id,
                            str(source.get("role") or "appearance"),
                            str(source.get("name") or path.name),
                            stream,
                            stat.st_size,
                        )
                    known_hashes.add(digest)
                source_state[source_key] = fingerprint
                state_changed = True
            except (OSError, ValidationError) as exc:
                warnings.append("%s：%s" % (path.name, exc))
        if state_changed:
            asset.metadata["director_reference_sources"] = source_state
            asset = self.repository.update_asset(asset)
        return asset, warnings

    @staticmethod
    def _file_sha256(path: Path) -> str:
        digest = hashlib.sha256()
        with open(path, "rb") as source:
            while True:
                chunk = source.read(1024 * 1024)
                if not chunk:
                    break
                digest.update(chunk)
        return digest.hexdigest()

    @staticmethod
    def _asset_payload(asset: Asset) -> dict[str, Any]:
        payload = asset.to_dict()
        payload["director_asset_id"] = asset.metadata.get("director_asset_id")
        return payload
