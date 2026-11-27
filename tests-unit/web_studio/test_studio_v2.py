from __future__ import annotations

import io
import sqlite3
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from web.studio.application import StudioService
from web.studio.domain import Artifact, Asset, CapabilityError, Project, ValidationError
from web.studio.director_bridge import DirectorStudioBridge
from web.studio.infrastructure.files import LocalFileStore
from web.studio.infrastructure.repository import SQLiteProjectRepository
from web.studio.planning import CreativePlanner


class FakeModel:
    def __init__(self, responses=None, available=True, name="fake-local"):
        self.responses = list(responses or [])
        self.is_available = available
        self.name = name

    def available(self):
        return self.is_available, "ready" if self.is_available else "offline"

    def complete_json(self, system, user, images=None):
        if not self.is_available:
            raise CapabilityError("offline")
        return self.responses.pop(0)


class FakeBlender:
    def capability(self):
        return {"available": True, "detail": "fake"}

    def build_from_plan(self, plan, output_dir):
        output_dir.mkdir(parents=True, exist_ok=True)
        glb = output_dir / "model.glb"
        blend = output_dir / "model.blend"
        glb.write_bytes(b"glTF")
        blend.write_bytes(b"BLENDER")
        return {"glb": glb, "blend": blend}

    def render_six_views(self, source, output_dir):
        output_dir.mkdir(parents=True, exist_ok=True)
        result = {}
        for name in ("front", "back", "left", "right", "top", "bottom"):
            path = output_dir / (name + ".png")
            path.write_bytes(b"\x89PNG\r\n\x1a\n")
            result[name] = path
        return result

    def render_beauty(self, source, output_dir):
        output_dir.mkdir(parents=True, exist_ok=True)
        result = {}
        for name in ("three_quarter", "front", "side"):
            path = output_dir / (name + ".png")
            path.write_bytes(b"\x89PNG\r\n\x1a\n")
            result[name] = path
            depth = output_dir / (name + "_depth.png")
            depth.write_bytes(b"\x89PNG\r\n\x1a\n")
            result[name + "_depth"] = depth
        return result

    def split_scene(self, source, output_dir):
        output_dir.mkdir(parents=True, exist_ok=True)
        path = output_dir / "part.glb"
        path.write_bytes(b"glTF")
        return [{"name": "Part A", "path": str(path), "bounds": {"size": [1, 2, 3]}}]


class FakeCad:
    def capability(self):
        return {"step": {"available": True}, "max": {"available": False}}

    def can_handle(self, suffix):
        return True

    def decompose(self, source, output_dir):
        output_dir.mkdir(parents=True, exist_ok=True)
        result = []
        for index in range(2):
            path = output_dir / ("part_%d.glb" % index)
            path.write_bytes(b"glTF")
            result.append({"name": "Part %d" % (index + 1), "path": str(path), "bounds": {"size": [1, 1, 1]}})
        return result


class FakeImageGenerator:
    def __init__(self, available=True):
        self.is_available = available
        self.calls = []

    def capability(self):
        return {"available": self.is_available, "detail": "fake", "endpoint": "fake://local"}

    def restyle(self, source, prompt, output_dir, steps=20, seed=0, prefix="studio_restyle",
                resolution=1024, control_image=None, control_strength=1.0):
        if not self.is_available:
            raise CapabilityError("图像生成服务离线")
        output_dir.mkdir(parents=True, exist_ok=True)
        self.calls.append({
            "source": Path(source).name, "prompt": prompt, "steps": steps, "prefix": prefix,
            "control": Path(control_image).name if control_image else "",
        })
        path = output_dir / (prefix + "_00001_.png")
        path.write_bytes(b"\x89PNG\r\n\x1a\n")
        return [path]


def repository(tmp_path):
    return SQLiteProjectRepository(tmp_path / "studio.sqlite3")


def test_repository_keeps_project_assets_and_revision(tmp_path):
    repo = repository(tmp_path)
    project = repo.create_project(Project(id="project_1", name="机械臂", idea="展示潜力"))
    assert project.revision == 0
    project = repo.update_project_brief(project.id, "展示协同与潜力")
    assert project.idea == "展示协同与潜力"
    assert project.revision == 1
    assert repo.list_projects()[0].id == project.id


def test_repository_migrates_v1_shot_director_fields(tmp_path):
    db_path = tmp_path / "studio.sqlite3"
    with sqlite3.connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE studio_schema (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
            INSERT INTO studio_schema(version, applied_at) VALUES(1, '2026-01-01T00:00:00Z');
            CREATE TABLE studio_shots (
                id TEXT PRIMARY KEY, project_id TEXT NOT NULL, position INTEGER NOT NULL, title TEXT NOT NULL,
                duration_seconds REAL NOT NULL, action TEXT NOT NULL, dialogue TEXT NOT NULL DEFAULT '',
                shot_size TEXT NOT NULL, camera TEXT NOT NULL, visual_prompt TEXT NOT NULL,
                asset_ids_json TEXT NOT NULL DEFAULT '[]', resolutions_json TEXT NOT NULL DEFAULT '[]'
            );
            """
        )
    SQLiteProjectRepository(db_path)
    with sqlite3.connect(db_path) as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(studio_shots)")}
        versions = {row[0] for row in conn.execute("SELECT version FROM studio_schema")}
    assert {"scene", "composition", "sound"} <= columns
    assert 2 in versions


def test_planner_normalizes_abstract_language_and_assets():
    model = FakeModel([
        {"title": "向前", "logline": "从原型走向协同", "script": "机械臂从静止到协同运转，展望下一阶段。"},
        {
            "assets": [{"name": "机械臂", "kind": "equipment", "description": "六轴机械臂", "build_brief": "关节分件"}],
            "shots": [{
                "number": 1, "title": "启动", "duration_seconds": 6, "action": "机械臂各关节依次启动",
                "scene": "内景 · 产线 · 夜", "composition": "中景，低角度，引导线构图",
                "camera": "缓慢推进，聚焦启动动作", "sound": "伺服电机启动声",
                "asset_names": ["机械臂"], "abstract_resolutions": [{
                    "source_text": "展望", "meaning": "下一阶段可扩展能力", "visible_evidence": ["备用工位依次点亮"],
                    "shot_treatment": "由关节特写拉到整线", "confidence": 0.8, "needs_confirmation": False,
                }],
            }],
        },
    ])
    planner = CreativePlanner(model)
    script, mode, warning = planner.develop("机械臂的潜力")
    assert "《向前》" in script
    assert mode == "model:fake-local"
    assert not warning
    project = Project(id="project_1", name="机械臂", idea="机械臂的潜力", script=script)
    shots, assets, mode, warning = planner.breakdown(project)
    assert assets[0].kind == "equipment"
    assert shots[0].asset_ids == [assets[0].id]
    assert shots[0].scene == "内景 · 产线 · 夜"
    assert shots[0].composition == "中景，低角度，引导线构图"
    assert shots[0].sound == "伺服电机启动声"
    assert shots[0].abstract_resolutions[0].visible_evidence == ["备用工位依次点亮"]
    assert mode == "model:fake-local"
    assert not warning


def test_planner_falls_back_without_local_model():
    planner = CreativePlanner(FakeModel(available=False))
    script, mode, warning = planner.develop("展示产品的潜力与未来")
    assert mode == "rules"
    assert "潜力" in script
    assert "offline" in warning
    project = Project(id="project_1", name="产品片", idea="潜力", script=script)
    shots, assets, mode, warning = planner.breakdown(project)
    assert shots
    assert assets
    assert mode == "rules"
    assert any(item.source_text == "潜力" for item in shots[0].abstract_resolutions)
    assert shots[0].scene
    assert shots[0].composition
    assert shots[0].sound


def test_file_store_validates_image_magic_and_containment(tmp_path):
    files = LocalFileStore(tmp_path / "files")
    payload = b"\x89PNG\r\n\x1a\n" + b"fake-image"
    stored, mime, digest = files.save_image(io.BytesIO(payload), len(payload), "参考.png", "project_1", "asset_1")
    assert mime == "image/png"
    assert len(digest) == 64
    assert files.resolve(stored).read_bytes() == payload
    with pytest.raises(ValidationError):
        files.save_image(io.BytesIO(b"not an image"), 12, "bad.png", "project_1", "asset_1")
    with pytest.raises(ValidationError):
        files.resolve("../../outside.txt")


def test_file_store_validates_import_signature(tmp_path):
    files = LocalFileStore(tmp_path / "files")
    payload = b"glTF" + (2).to_bytes(4, "little") + (12).to_bytes(4, "little")
    stored, digest = files.save_import(io.BytesIO(payload), len(payload), "model.glb", "project_1")
    assert len(digest) == 64
    assert files.resolve(stored).read_bytes() == payload
    with pytest.raises(ValidationError):
        files.save_import(io.BytesIO(b"not a glb"), 9, "model.glb", "project_1")


def test_director_bridge_syncs_asset_and_reference_once(tmp_path):
    repo = repository(tmp_path)
    files = LocalFileStore(tmp_path / "files")
    service = StudioService(repo, files, CreativePlanner(FakeModel(available=False)), FakeBlender(), FakeCad())
    bridge = DirectorStudioBridge(SimpleNamespace(service=service))
    reference = tmp_path / "reference.png"
    reference.write_bytes(b"\x89PNG\r\n\x1a\n" + b"director-reference")
    source = [{
        "id": "legacy_asset_1", "kind": "scene", "name": "装配车间", "description": "银灰色工业空间",
        "file": "assets/base.png", "views": {"front": "assets/front.png"},
        "references": [{"path": reference, "name": "reference.png", "role": "appearance"}],
    }]
    try:
        first = bridge.sync("legacy_project_1", "导演台项目", source)
        second = bridge.sync("legacy_project_1", "导演台项目", source)
        assert first["assets"][0]["kind"] == "environment"
        assert first["assets"][0]["director_asset_id"] == "legacy_asset_1"
        assert len(first["assets"][0]["references"]) == 1
        assert len(second["assets"][0]["references"]) == 1
        assert second["assets"][0]["references"][0]["url"].startswith("/media/")
    finally:
        service.close()


def test_model_job_persists_model_and_six_views(tmp_path):
    repo = repository(tmp_path)
    files = LocalFileStore(tmp_path / "files")
    model = FakeModel([
        {"title": "设备片", "script": "设备启动。"},
        {
            "assets": [{"name": "设备", "kind": "equipment", "description": "方形设备", "build_brief": "白模"}],
            "shots": [{"action": "设备启动", "asset_names": ["设备"]}],
        },
        {
            "summary": "方形设备白模", "confidence": 0.7, "needs_confirmation": False,
            "primitives": [{"name": "body", "type": "box", "location": [0, 0, .5], "rotation_deg": [0, 0, 0], "size": [1, 1, 1], "color": [.5, .6, .7, 1]}],
        },
    ])
    service = StudioService(repo, files, CreativePlanner(model), FakeBlender(), FakeCad())
    try:
        project = service.create_project("设备", "设备启动")
        project, _ = service.plan_project(project.id)
        job = service.enqueue_model(project.assets[0].id)
        for _ in range(200):
            job = service.get_job(job.id)
            if job.status not in {"queued", "running"}:
                break
            time.sleep(.01)
        assert job.status == "succeeded", job.error
        asset = service.get_project(project.id).assets[0]
        assert asset.status == "views_ready"
        assert len([item for item in asset.artifacts if item.kind == "geometry_view"]) == 6
        assert any(item.kind == "model_glb" for item in asset.artifacts)
    finally:
        service.close()


def test_planned_asset_rebuilds_generated_model_but_imported_part_reuses_source(tmp_path):
    repo = repository(tmp_path)
    files = LocalFileStore(tmp_path / "files")
    service = StudioService(repo, files, CreativePlanner(FakeModel(available=False)), FakeBlender(), FakeCad())
    try:
        generated = files.root / "generated.glb"
        generated.write_bytes(b"glTF")
        imported = files.root / "imported.glb"
        imported.write_bytes(b"glTF")
        project = service.create_project("重建策略")
        planned = Asset(id="asset_planned", project_id=project.id, kind="product", name="产品", description="产品")
        planned.artifacts.append(Artifact(id="artifact_generated", kind="model_glb", stored_path=files.relative(generated)))
        imported_part = Asset(id="asset_imported", project_id=project.id, kind="part", name="零件", description="零件", source_kind="glb")
        imported_part.artifacts.append(Artifact(id="artifact_imported", kind="model", stored_path=files.relative(imported)))
        assert service._existing_model(planned) is None
        assert service._existing_model(imported_part) == imported
    finally:
        service.close()


def test_import_job_creates_assembly_parts(tmp_path):
    repo = repository(tmp_path)
    files = LocalFileStore(tmp_path / "files")
    service = StudioService(repo, files, CreativePlanner(FakeModel(available=False)), FakeBlender(), FakeCad())
    try:
        project = service.create_project("拆件")
        payload = b"glTF" + (2).to_bytes(4, "little") + (12).to_bytes(4, "little")
        job = service.enqueue_import(project.id, "assembly.glb", io.BytesIO(payload), len(payload))
        for _ in range(200):
            job = service.get_job(job.id)
            if job.status not in {"queued", "running"}:
                break
            time.sleep(.01)
        assert job.status == "succeeded", job.error
        project = service.get_project(project.id)
        assert len([item for item in project.assets if item.kind == "assembly"]) == 1
        assert len([item for item in project.assets if item.kind == "part"]) == 2
    finally:
        service.close()


def test_reference_image_job_creates_concept_view(tmp_path):
    repo = repository(tmp_path)
    files = LocalFileStore(tmp_path / "files")
    generator = FakeImageGenerator()
    service = StudioService(repo, files, CreativePlanner(FakeModel(available=False)), FakeBlender(), FakeCad(), generator)
    try:
        project = service.create_project("参考图生图")
        repo.add_derived_assets(project.id, [Asset(
            id="asset_1", project_id=project.id, kind="equipment", name="设备", description="金属外壳设备",
        )])
        payload = b"\x89PNG\r\n\x1a\n" + b"reference"
        service.add_reference("asset_1", "appearance", "ref.png", io.BytesIO(payload), len(payload))
        job = service.enqueue_reference_image("asset_1")
        for _ in range(300):
            job = service.get_job(job.id)
            if job.status not in {"queued", "running"}:
                break
            time.sleep(.01)
        assert job.status == "succeeded", job.error
        asset = repo.get_asset("asset_1")
        assert [item.kind for item in asset.artifacts] == ["concept_view"]
        assert asset.status == "concept_ready"
        assert generator.calls[0]["prefix"] == "studio_reference"
        assert generator.calls[0]["source"].endswith(".png")
    finally:
        service.close()


def test_reference_image_job_blocked_without_reference(tmp_path):
    repo = repository(tmp_path)
    files = LocalFileStore(tmp_path / "files")
    service = StudioService(repo, files, CreativePlanner(FakeModel(available=False)), FakeBlender(), FakeCad(), FakeImageGenerator())
    try:
        project = service.create_project("缺参考图")
        repo.add_derived_assets(project.id, [Asset(
            id="asset_1", project_id=project.id, kind="equipment", name="设备", description="",
        )])
        job = service.enqueue_reference_image("asset_1")
        for _ in range(300):
            job = service.get_job(job.id)
            if job.status not in {"queued", "running"}:
                break
            time.sleep(.01)
        assert job.status == "blocked"
        assert "参考图" in job.error
        assert repo.get_asset("asset_1").status == "blocked"
    finally:
        service.close()


def test_model_image_job_renders_beauty_then_restyles(tmp_path):
    repo = repository(tmp_path)
    files = LocalFileStore(tmp_path / "files")
    generator = FakeImageGenerator()
    service = StudioService(repo, files, CreativePlanner(FakeModel(available=False)), FakeBlender(), FakeCad(), generator)
    try:
        project = service.create_project("模型生图")
        source = files.root / "imported.glb"
        source.write_bytes(b"glTF")
        asset = Asset(id="asset_1", project_id=project.id, kind="equipment", name="设备", description="金属外壳设备")
        asset.artifacts.append(Artifact(id="artifact_1", kind="source_model", stored_path=files.relative(source)))
        repo.add_derived_assets(project.id, [asset])
        job = service.enqueue_model_image("asset_1")
        for _ in range(300):
            job = service.get_job(job.id)
            if job.status not in {"queued", "running"}:
                break
            time.sleep(.01)
        assert job.status == "succeeded", job.error
        asset = repo.get_asset("asset_1")
        kinds = [item.kind for item in asset.artifacts]
        assert kinds.count("render_view") == 3
        assert kinds.count("control_map") == 3
        assert kinds.count("concept_view") == 1
        assert asset.status == "concept_ready"
        # 外观底图与结构条件都必须是 3/4 视角那张：它同时露出正面和侧面，AI 最不容易把结构猜错
        assert generator.calls[0]["source"] == "three_quarter.png"
        assert generator.calls[0]["control"] == "three_quarter_depth.png"
    finally:
        service.close()
