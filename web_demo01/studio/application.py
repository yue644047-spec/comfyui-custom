from __future__ import annotations

import copy
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import BinaryIO

from .domain import (
    ARTIFACT_CONCEPT_VIEW,
    ARTIFACT_CONTROL_MAP,
    ARTIFACT_GEOMETRY_VIEW,
    ARTIFACT_RENDER_VIEW,
    ARTIFACT_SECTION_VIEW,
    ASSET_KINDS,
    REFERENCE_ROLES,
    Artifact,
    Asset,
    CapabilityError,
    Job,
    NotFoundError,
    Project,
    ReferenceImage,
    ValidationError,
    new_id,
    utc_now,
)
from .planning import CreativePlanner
from .infrastructure.graph import Neo4jAssetGraph
from .infrastructure.library import KIND_TO_LIBRARY, LIBRARY_TO_KIND, LocalAssetLibrary, entity_id, tags_for
from .ports import BlenderAutomation, CadAutomation, FileStore, ImageGenerator, ProjectRepository


# 六视图在库里的角色与中文名。底图单独一档（role=base），它和图上的六个子节点是并列的七个。
VIEW_ROLES = ("front", "back", "left", "right", "top", "bottom")
VIEW_LABELS = {
    "front": "前视图", "back": "后视图", "left": "左视图",
    "right": "右视图", "top": "顶视图", "bottom": "底视图",
}

# 能力探测要连 Neo4j 和 ComfyUI，两个都没起时一次要十几秒。资产库、三维台每次打开
# 都会经 /api/studio/project 问一遍，探测本身不该跟着每个请求跑。
CAPABILITY_TTL_SECONDS = 20.0


# Qwen-Image 2.1 的文本塔就是 Qwen3-VL，中文指令直接能懂，不必先翻成英文。
# 两条链路各有一句默认指令：用户不写就用它，写了就完全按用户的来。
REFERENCE_RESTYLE_PROMPT = (
    "以这张参考图为准，保持主体的外形、结构与比例完全不变，生成该资产的写实设定图："
    "统一的中性影棚光线、清晰的材质与表面细节、干净的中性灰背景。"
)
MODEL_RESTYLE_PROMPT = (
    "参考图是三维白模渲染图。保持物体的结构、比例与视角完全不变，把它渲染成写实效果图："
    "补上真实材质与表面质感、合理的光照与阴影、干净的深灰渐变背景，产品摄影质感。"
)
SECTION_RESTYLE_PROMPT = (
    "参考图是三维剖面渲染图：物体沿一个平面被切开，露出的截面是红色。"
    "保持切口的形状与位置、被切开的结构完全不变，把它渲染成写实的工艺制造剖视图："
    "截面做成金属切开后的断面材质，内部结构件各自给出合理材质与明暗，外部壳体保留原有质感，"
    "冷调影棚光，干净的深灰渐变背景。"
)
# 带 ControlNet 时的成图边长。2.1 的控制网是 VACE 式双流，每个注入 block 都要多跑一遍控制流：
# 1024 实测能出图（约 140 秒）但显存顶到 15.4/16 GB，余量太小，别的模型一占就卡死；
# 768 只要 48 秒且留出安全余量，资产图够用。
CONTROLNET_RESOLUTION = 768


class StudioService:
    def __init__(
        self,
        repository: ProjectRepository,
        files: FileStore,
        planner: CreativePlanner,
        blender: BlenderAutomation,
        cad: CadAutomation,
        image_generator: ImageGenerator | None = None,
        library: LocalAssetLibrary | None = None,
        graph: Neo4jAssetGraph | None = None,
    ):
        self.repository = repository
        self.files = files
        self.planner = planner
        self.blender = blender
        self.cad = cad
        self.image_generator = image_generator
        self.library = library
        self.graph = graph
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="studio-worker")
        self._capabilities_cache = None
        self._capabilities_at = 0.0
        self._capabilities_lock = threading.Lock()
        self.repository.fail_interrupted_jobs()

    def create_project(self, name: str, idea: str = "") -> Project:
        name = str(name or "").strip()[:120]
        idea = str(idea or "").strip()[:12000]
        if not name:
            raise ValidationError("项目名称不能为空")
        project = Project(id=new_id("project"), name=name, idea=idea)
        return self.repository.create_project(project)

    def list_projects(self) -> list[Project]:
        return self.repository.list_projects()

    def get_project(self, project_id: str) -> Project:
        return self.repository.get_project(project_id)

    def plan_project(self, project_id: str, idea: str = "") -> tuple[Project, list[str]]:
        project = self.repository.get_project(project_id)
        idea = str(idea or project.idea).strip()[:12000]
        if not idea:
            raise ValidationError("先写一句创意简报")
        warnings = []
        if idea != project.idea:
            project = self.repository.update_project_brief(project_id, idea)
        script, script_mode, warning = self.planner.develop(idea)
        if warning:
            warnings.append("脚本模型降级：" + warning)
        project = self.repository.update_project_script(project_id, script, script_mode)
        shots, assets, breakdown_mode, warning = self.planner.breakdown(project)
        if warning:
            warnings.append("拆解模型降级：" + warning)
        project = self.repository.replace_breakdown(project_id, shots, assets, breakdown_mode)
        return project, warnings

    def develop_project(self, project_id: str, idea: str = "") -> tuple[Project, list[str]]:
        project = self.repository.get_project(project_id)
        idea = str(idea or project.idea).strip()[:12000]
        if not idea:
            raise ValidationError("先写一句创意简报")
        if idea != project.idea:
            project = self.repository.update_project_brief(project_id, idea)
        script, mode, warning = self.planner.develop(idea)
        project = self.repository.update_project_script(project_id, script, mode)
        return project, ["脚本模型降级：" + warning] if warning else []

    def breakdown_project(self, project_id: str) -> tuple[Project, list[str]]:
        project = self.repository.get_project(project_id)
        shots, assets, mode, warning = self.planner.breakdown(project)
        project = self.repository.replace_breakdown(project_id, shots, assets, mode)
        return project, ["拆解模型降级：" + warning] if warning else []

    def update_asset(self, asset_id: str, changes: dict) -> Asset:
        asset = self.repository.get_asset(asset_id)
        if "name" in changes:
            asset.name = str(changes.get("name") or "").strip()[:160]
            if not asset.name:
                raise ValidationError("资产名称不能为空")
        if "description" in changes:
            asset.description = str(changes.get("description") or "").strip()[:4000]
        if "build_brief" in changes:
            asset.build_brief = str(changes.get("build_brief") or "").strip()[:4000]
        if "kind" in changes:
            kind = str(changes.get("kind") or "").strip().lower()
            if kind not in ASSET_KINDS:
                raise ValidationError("未知资产类型：" + kind)
            asset.kind = kind
        return self.repository.update_asset(asset)

    def add_reference(self, asset_id: str, role: str, original_name: str, stream: BinaryIO, size: int) -> Asset:
        asset = self.repository.get_asset(asset_id)
        role = str(role or "appearance").strip().lower()
        if role not in REFERENCE_ROLES:
            raise ValidationError("未知参考图角色：" + role)
        stored_path, mime_type, digest = self.files.save_image(stream, size, original_name, asset.project_id, asset.id)
        reference = ReferenceImage(
            id=new_id("reference"), role=role, original_name=Path(original_name or "reference").name[:200],
            stored_path=stored_path, mime_type=mime_type, sha256=digest,
        )
        try:
            return self.repository.add_reference(asset.id, reference)
        except Exception:
            self.files.delete_if_exists(stored_path)
            raise

    def enqueue_model(self, asset_id: str) -> Job:
        asset = self.repository.get_asset(asset_id)
        job = Job(id=new_id("job"), project_id=asset.project_id, asset_id=asset.id, kind="model_and_six_views")
        job = self.repository.create_job(job)
        asset.status = "model_queued"
        self.repository.update_asset(asset)
        self.executor.submit(self._run_model_job, job.id)
        return job

    def enqueue_import(
        self,
        project_id: str,
        original_name: str,
        stream: BinaryIO,
        size: int,
        parent_asset_id: str = "",
    ) -> Job:
        self.repository.get_project(project_id)
        if parent_asset_id:
            parent = self.repository.get_asset(parent_asset_id)
            if parent.project_id != project_id:
                raise ValidationError("父资产不属于当前项目")
        stored_path, digest = self.files.save_import(stream, size, original_name, project_id)
        job = Job(
            id=new_id("job"), project_id=project_id, asset_id=parent_asset_id, kind="decompose_3d_source",
            input={"stored_path": stored_path, "original_name": Path(original_name or "model").name[:200], "sha256": digest},
        )
        job = self.repository.create_job(job)
        self.executor.submit(self._run_import_job, job.id)
        return job

    def enqueue_reference_image(self, asset_id: str, prompt: str = "", steps: int = 20, seed: int = 0) -> Job:
        """参考图 → 效果图：拿资产已上传的参考图当底图，交给 Qwen-Image 重绘。"""
        asset = self.repository.get_asset(asset_id)
        job = Job(
            id=new_id("job"), project_id=asset.project_id, asset_id=asset.id, kind="reference_to_image",
            input={"prompt": str(prompt or "").strip()[:4000], "steps": steps, "seed": seed},
        )
        job = self.repository.create_job(job)
        asset.status = "concept_queued"
        self.repository.update_asset(asset)
        self.executor.submit(self._run_reference_image_job, job.id)
        return job

    def enqueue_model_image(self, asset_id: str, prompt: str = "", steps: int = 20, seed: int = 0) -> Job:
        """三维文件 → 效果图：先让 Blender 渲染出结构基准图，再交给 Qwen-Image 重绘。

        没有三维文件时先建一个可编辑白模，走的是和「建模并生成六视图」同一条路。
        """
        asset = self.repository.get_asset(asset_id)
        job = Job(
            id=new_id("job"), project_id=asset.project_id, asset_id=asset.id, kind="model_to_image",
            input={"prompt": str(prompt or "").strip()[:4000], "steps": steps, "seed": seed},
        )
        job = self.repository.create_job(job)
        asset.status = "concept_queued"
        self.repository.update_asset(asset)
        self.executor.submit(self._run_model_image_job, job.id)
        return job

    def enqueue_section_image(self, asset_id: str, prompt: str = "", steps: int = 20, seed: int = 0) -> Job:
        """剖面生图：Blender 切掉一半出剖面图，再交给 ComfyUI 工作流画成效果图。

        和「模型生图」同一套路，只把渲染源换成切开的几何 —— Blender 只负责
        「切开之后长什么样」，材质与光影仍然交给工作流，不在这里多做一步。
        """
        asset = self.repository.get_asset(asset_id)
        job = Job(
            id=new_id("job"), project_id=asset.project_id, asset_id=asset.id, kind="section_to_image",
            input={"prompt": str(prompt or "").strip()[:4000], "steps": steps, "seed": seed},
        )
        job = self.repository.create_job(job)
        asset.status = "concept_queued"
        self.repository.update_asset(asset)
        self.executor.submit(self._run_section_image_job, job.id)
        return job

    def get_job(self, job_id: str) -> Job:
        return self.repository.get_job(job_id)

    def list_jobs(self, project_id: str = "", limit: int = 50) -> list[Job]:
        return self.repository.list_jobs(project_id, limit)

    def capabilities(self) -> dict:
        """二十秒内复用上一次的探测结果。

        Neo4j / ComfyUI 没起时一次探测十几秒，而资产库和三维台的每个请求都要问一遍，
        用户看到的就是「打开面板一直转圈」。能力是否在线不会在一秒内变来变去，
        缓存一份既省时间，也不会让界面说错话。
        """
        now = time.monotonic()
        with self._capabilities_lock:
            if self._capabilities_cache is None or now - self._capabilities_at >= CAPABILITY_TTL_SECONDS:
                self._capabilities_cache = self._probe_capabilities()
                self._capabilities_at = now
            return copy.deepcopy(self._capabilities_cache)

    def _probe_capabilities(self) -> dict:
        text_ok, text_detail = self.planner.text_model.available()
        vision_ok, vision_detail = self.planner.vision_model.available()
        return {
            "planner": {"available": text_ok, "model": self.planner.text_model.name, "detail": text_detail, "fallback": "本地规则"},
            "vision_planner": {"available": vision_ok, "model": self.planner.vision_model.name, "detail": vision_detail, "fallback": "占位白模"},
            "blender": self.blender.capability(),
            "cad": self.cad.capability(),
            "image": self.image_generator.capability() if self.image_generator else {
                "available": False, "detail": "未配置图像生成服务（ComfyUI）", "endpoint": "",
            },
            "library": {
                "available": self.library is not None,
                "detail": "与导演台共用全局素材库" if self.library else "未配置素材库",
                "entries": len(self.library.load()) if self.library else 0,
            },
            "graph": self.graph.capability() if self.graph else {"available": False, "detail": "未配置图谱"},
        }

    def close(self) -> None:
        self.executor.shutdown(wait=False, cancel_futures=True)

    def _run_model_job(self, job_id: str) -> None:
        job = self.repository.get_job(job_id)
        try:
            asset = self.repository.get_asset(job.asset_id)
            self._job_progress(job, "running", "分析资产与参考图", 8)
            existing = self._existing_model(asset)
            warning = ""
            plan = None
            job_dir = self.files.job_dir(job.id)
            if existing:
                source = existing
                self._job_progress(job, "running", "使用已有三维文件", 35)
            else:
                reference_paths = [self.files.resolve(item.stored_path) for item in asset.references]
                plan, warning = self.planner.geometry_plan(asset, reference_paths)
                (job_dir / "scene_plan.json").write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")
                asset.status = "modeling"
                asset.metadata["geometry_plan"] = plan
                self.repository.update_asset(asset)
                self._job_progress(job, "running", "Blender 构建白模", 32)
                files = self.blender.build_from_plan(plan, job_dir / "model")
                source = files.get("glb") or files.get("blend")
                if not source:
                    raise RuntimeError("Blender 没有返回模型文件")
                for kind, path in files.items():
                    self.repository.add_artifact(asset.id, Artifact(
                        id=new_id("artifact"), kind="model_" + kind, stored_path=self.files.relative(path), job_id=job.id,
                        metadata={"planner": plan.get("planner"), "confidence": plan.get("confidence"), "needs_confirmation": plan.get("needs_confirmation")},
                    ))
            self._job_progress(job, "running", "渲染 3D 正交六视图", 68)
            views = self.blender.render_six_views(source, job_dir / "geometry_views")
            view_output = {}
            for direction, path in views.items():
                artifact = Artifact(
                    id=new_id("artifact"), kind=ARTIFACT_GEOMETRY_VIEW, stored_path=self.files.relative(path), job_id=job.id,
                    metadata={"direction": direction, "projection": "orthographic", "source": self.files.relative(source)},
                )
                self.repository.add_artifact(asset.id, artifact)
                view_output[direction] = artifact.to_dict()
            asset = self.repository.get_asset(asset.id)
            asset.status = "views_ready"
            self.repository.update_asset(asset)
            job.output = {"asset_id": asset.id, "views": view_output, "warning": warning, "plan": plan or {"planner": "existing_model"}}
            # 六视图齐了正好是「一张底图 + 六个视图」这一组，作业一完成就入库
            self._attach_library(asset.id, job)
            self._job_progress(job, "succeeded", "模型与六视图已完成", 100)
        except CapabilityError as exc:
            self._finish_job_error(job, "blocked", str(exc))
        except Exception as exc:
            self._finish_job_error(job, "failed", "%s: %s" % (type(exc).__name__, exc))

    def _run_import_job(self, job_id: str) -> None:
        job = self.repository.get_job(job_id)
        try:
            source = self.files.resolve(job.input["stored_path"])
            self._job_progress(job, "running", "识别格式与装配结构", 10)
            parts = self.cad.decompose(source, self.files.job_dir(job.id) / "decomposition")
            if not parts:
                raise RuntimeError("文件中没有可拆出的几何零件")
            self._job_progress(job, "running", "建立零件资产", 72)
            parent_id = job.asset_id
            created = []
            if not parent_id:
                parent = Asset(
                    id=new_id("asset"), project_id=job.project_id, kind="assembly", name=Path(job.input["original_name"]).stem[:160],
                    description="由 %s 导入的装配体" % job.input["original_name"], status="modeled", source_kind=source.suffix.lower().lstrip("."),
                    metadata={"source_hash": job.input["sha256"], "source_path": job.input["stored_path"]},
                )
                self.repository.add_derived_assets(job.project_id, [parent])
                parent_id = parent.id
                created.append(parent)
            parent = self.repository.get_asset(parent_id)
            source_kind = "source_model" if source.suffix.lower() in {".blend", ".glb", ".fbx", ".obj", ".stl"} else "source_cad"
            self.repository.add_artifact(parent_id, Artifact(
                id=new_id("artifact"), kind=source_kind, stored_path=job.input["stored_path"], job_id=job.id,
                metadata={"original_name": job.input["original_name"], "sha256": job.input["sha256"]},
            ))
            derived = []
            for index, part in enumerate(parts, 1):
                path = Path(str(part.get("path") or ""))
                stored_path = self.files.relative(path)
                name = str(part.get("name") or "零件 %03d" % index).strip()[:160]
                asset = Asset(
                    id=new_id("asset"), project_id=job.project_id, parent_asset_id=parent_id, kind="part", name=name,
                    description="从 %s 拆出的零件" % job.input["original_name"], build_brief="保留源文件层级、包围盒与单位；语义名称需人工复核。",
                    status="pending_review", source_kind=source.suffix.lower().lstrip("."), metadata={key: value for key, value in part.items() if key != "path"},
                )
                derived.append(asset)
                created.append(asset)
                part["stored_path"] = stored_path
            self.repository.add_derived_assets(job.project_id, derived)
            for asset, part in zip(derived, parts):
                self.repository.add_artifact(asset.id, Artifact(
                    id=new_id("artifact"), kind="model", stored_path=part["stored_path"], job_id=job.id,
                    metadata={key: value for key, value in part.items() if key not in {"path", "stored_path"}},
                ))
            parent = self.repository.get_asset(parent_id)
            parent.status = "modeled"
            self.repository.update_asset(parent)
            # 装配体自己先入图谱；零件要等人工逐个确认之后再入 ——
            # 源文件里的对象名（Body1、Solid003）不是人能用的零件名，
            # 没确认就入图等于把噪声当知识，检索时还会互相干扰
            self._attach_library(parent_id, job)
            job.output = {
                "assembly_asset_id": parent_id,
                "part_asset_ids": [item.id for item in derived],
                "part_count": len(derived),
                "pending_review": len(derived),
            }
            self._job_progress(job, "succeeded", "白模拆件完成", 100)
        except CapabilityError as exc:
            self._finish_job_error(job, "blocked", str(exc))
        except Exception as exc:
            self._finish_job_error(job, "failed", "%s: %s" % (type(exc).__name__, exc))

    def _run_reference_image_job(self, job_id: str) -> None:
        job = self.repository.get_job(job_id)
        try:
            asset = self.repository.get_asset(job.asset_id)
            self._job_progress(job, "running", "读取参考图", 12)
            reference = self._pick_reference(asset)
            if reference is None:
                raise CapabilityError("这个资产还没有参考图；先在「上传参考图」里传一张，再用它出效果图")
            source = self.files.resolve(reference.stored_path)
            prompt = str(job.input.get("prompt") or "").strip() or REFERENCE_RESTYLE_PROMPT
            images = self._restyle(job, source, prompt, "reference")
            outputs = self._record_concept(asset, job, images, {"source": "reference", "reference_id": reference.id})
            job.output = {"asset_id": asset.id, "images": outputs, "prompt": prompt}
            self._attach_library(asset.id, job)
            self._job_progress(job, "succeeded", "参考图效果图已完成", 100)
        except CapabilityError as exc:
            self._finish_job_error(job, "blocked", str(exc))
        except Exception as exc:
            self._finish_job_error(job, "failed", "%s: %s" % (type(exc).__name__, exc))

    def _run_model_image_job(self, job_id: str) -> None:
        job = self.repository.get_job(job_id)
        try:
            asset = self.repository.get_asset(job.asset_id)
            job_dir = self.files.job_dir(job.id)
            source_model = self._existing_model(asset)
            plan = None
            warning = ""
            if source_model:
                self._job_progress(job, "running", "使用已有三维文件", 12)
            else:
                self._job_progress(job, "running", "Blender 构建白模", 10)
                reference_paths = [self.files.resolve(item.stored_path) for item in asset.references]
                plan, warning = self.planner.geometry_plan(asset, reference_paths)
                (job_dir / "scene_plan.json").write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")
                asset.metadata["geometry_plan"] = plan
                self.repository.update_asset(asset)
                files = self.blender.build_from_plan(plan, job_dir / "model")
                source_model = files.get("glb") or files.get("blend")
                if not source_model:
                    raise RuntimeError("Blender 没有返回模型文件")
                for kind, path in files.items():
                    self.repository.add_artifact(asset.id, Artifact(
                        id=new_id("artifact"), kind="model_" + kind, stored_path=self.files.relative(path), job_id=job.id,
                        metadata={"planner": plan.get("planner"), "confidence": plan.get("confidence")},
                    ))
            self._job_progress(job, "running", "Blender 渲染结构基准图与深度图", 35)
            rendered = self.blender.render_beauty(source_model, job_dir / "render")
            if not rendered:
                raise RuntimeError("Blender 没有渲染出效果图")
            # <>_depth.png 是同一机位的深度图，交给 ControlNet 锁结构，不是给人看的效果图
            beauty = {name: path for name, path in rendered.items() if not name.endswith("_depth")}
            depths = {name: path for name, path in rendered.items() if name.endswith("_depth")}
            if not beauty:
                raise RuntimeError("Blender 只返回了深度图，没有外观渲染图")

            render_output = {}
            for name, path in beauty.items():
                artifact = Artifact(
                    id=new_id("artifact"), kind=ARTIFACT_RENDER_VIEW, stored_path=self.files.relative(path),
                    job_id=job.id,
                    metadata={"view": name, "projection": "perspective", "source": self.files.relative(source_model)},
                )
                self.repository.add_artifact(asset.id, artifact)
                render_output[name] = artifact.to_dict()
            control_output = {}
            for name, path in depths.items():
                artifact = Artifact(
                    id=new_id("artifact"), kind=ARTIFACT_CONTROL_MAP, stored_path=self.files.relative(path),
                    job_id=job.id, metadata={"view": name[: -len("_depth")], "channel": "depth"},
                )
                self.repository.add_artifact(asset.id, artifact)
                control_output[name] = artifact.to_dict()

            # 用 3/4 视角那张：它同时露出正面和侧面，AI 最不容易把结构猜错
            base_name = "three_quarter" if "three_quarter" in beauty else sorted(beauty)[0]
            control_image = depths.get(base_name + "_depth")
            if control_image is None:
                raise RuntimeError("缺少 %s 的深度图，无法给 ControlNet 提供结构条件" % base_name)
            prompt = str(job.input.get("prompt") or "").strip() or MODEL_RESTYLE_PROMPT
            images = self._restyle(job, beauty[base_name], prompt, "model", control_image=control_image)
            outputs = self._record_concept(asset, job, images, {
                "source": "model", "base_view": base_name, "model": self.files.relative(source_model),
                "control": "depth", "controlnet": True,
            })
            job.output = {
                "asset_id": asset.id, "renders": render_output, "controls": control_output,
                "images": outputs, "prompt": prompt, "warning": warning,
                "plan": plan or {"planner": "existing_model"},
            }
            self._attach_library(asset.id, job)
            self._job_progress(job, "succeeded", "模型效果图已完成", 100)
        except CapabilityError as exc:
            self._finish_job_error(job, "blocked", str(exc))
        except Exception as exc:
            self._finish_job_error(job, "failed", "%s: %s" % (type(exc).__name__, exc))

    def _run_section_image_job(self, job_id: str) -> None:
        job = self.repository.get_job(job_id)
        try:
            asset = self.repository.get_asset(job.asset_id)
            job_dir = self.files.job_dir(job.id)
            source_model = self._existing_model(asset)
            warning = ""
            if source_model:
                self._job_progress(job, "running", "使用已有三维文件", 12)
            else:
                self._job_progress(job, "running", "Blender 构建白模", 10)
                reference_paths = [self.files.resolve(item.stored_path) for item in asset.references]
                plan, warning = self.planner.geometry_plan(asset, reference_paths)
                (job_dir / "scene_plan.json").write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding="utf-8")
                asset.metadata["geometry_plan"] = plan
                self.repository.update_asset(asset)
                files = self.blender.build_from_plan(plan, job_dir / "model")
                source_model = files.get("glb") or files.get("blend")
                if not source_model:
                    raise RuntimeError("Blender 没有返回模型文件")
                for kind, path in files.items():
                    self.repository.add_artifact(asset.id, Artifact(
                        id=new_id("artifact"), kind="model_" + kind, stored_path=self.files.relative(path), job_id=job.id,
                        metadata={"planner": plan.get("planner"), "confidence": plan.get("confidence")},
                    ))

            self._job_progress(job, "running", "Blender 切开模型并渲染剖面", 35)
            rendered = self.blender.render_section(source_model, job_dir / "section")
            beauty = rendered.get("section")
            control = rendered.get("section_depth")
            if beauty is None:
                raise RuntimeError("Blender 没有返回剖面图")

            section_artifact = Artifact(
                id=new_id("artifact"), kind=ARTIFACT_SECTION_VIEW, stored_path=self.files.relative(beauty),
                job_id=job.id,
                metadata={"view": "section", "projection": "perspective", "cut": True,
                          "source": self.files.relative(source_model)},
            )
            self.repository.add_artifact(asset.id, section_artifact)
            control_artifact = None
            if control is not None:
                control_artifact = Artifact(
                    id=new_id("artifact"), kind=ARTIFACT_CONTROL_MAP, stored_path=self.files.relative(control),
                    job_id=job.id, metadata={"view": "section", "channel": "depth"},
                )
                self.repository.add_artifact(asset.id, control_artifact)

            prompt = str(job.input.get("prompt") or "").strip() or SECTION_RESTYLE_PROMPT
            images = self._restyle(job, beauty, prompt, "section", control_image=control)
            outputs = self._record_concept(asset, job, images, {
                "source": "section", "base_view": "section", "model": self.files.relative(source_model),
                "control": "depth" if control is not None else "", "controlnet": control is not None,
            })
            job.output = {
                "asset_id": asset.id,
                "section": section_artifact.to_dict(),
                "control": control_artifact.to_dict() if control_artifact else None,
                "images": outputs, "prompt": prompt, "warning": warning,
            }
            self._attach_library(asset.id, job)
            self._job_progress(job, "succeeded", "剖面效果图已完成", 100)
        except CapabilityError as exc:
            self._finish_job_error(job, "blocked", str(exc))
        except Exception as exc:
            self._finish_job_error(job, "failed", "%s: %s" % (type(exc).__name__, exc))

    @staticmethod
    def _pick_reference(asset: Asset) -> ReferenceImage | None:
        # 「外观」优先：它就是资产底图的意思；其余按用途的可代表性强弱排
        for role in ("appearance", "shape", "orthographic", "material", "detail", "scale", "sketch"):
            for reference in asset.references:
                if reference.role == role:
                    return reference
        return asset.references[0] if asset.references else None

    def _restyle(self, job: Job, source: Path, prompt: str, tag: str, control_image: Path | None = None) -> list[Path]:
        if self.image_generator is None:
            raise CapabilityError("没有配置图像生成服务；出效果图需要本机 ComfyUI（8188）")
        self._job_progress(job, "running", "ComfyUI 正在按结构重绘" if control_image else "ComfyUI 正在重绘", 65)
        extra = {}
        if control_image is not None:
            # 带 ControlNet 时必须压到 512：2.1 的控制网是 VACE 式双流，要在每个注入 block 上
            # 多跑一遍控制流，1024 的激活值会把 16GB 显存压爆（实测直接卡死在模型初始化）。
            extra["resolution"] = CONTROLNET_RESOLUTION
        return self.image_generator.restyle(
            source, prompt, self.files.job_dir(job.id) / ("concept_" + tag),
            steps=int(job.input.get("steps") or 20), seed=int(job.input.get("seed") or 0),
            prefix="studio_" + tag, control_image=control_image, **extra,
        )

    def _record_concept(self, asset: Asset, job: Job, images: list[Path], metadata: dict) -> list[dict]:
        outputs = []
        for path in images:
            artifact = Artifact(
                id=new_id("artifact"), kind=ARTIFACT_CONCEPT_VIEW, stored_path=self.files.relative(path),
                job_id=job.id, metadata=dict(metadata, generator="qwen_image_2.1"),
            )
            self.repository.add_artifact(asset.id, artifact)
            outputs.append(artifact.to_dict())
        fresh = self.repository.get_asset(asset.id)
        fresh.status = "concept_ready"
        self.repository.update_asset(fresh)
        return outputs

    def assembly_parts(self, asset_id: str) -> list[Asset]:
        """一个装配体下面拆出来的全部零件（含待确认的），确认界面按这个列表渲染。"""
        assembly = self.repository.get_asset(asset_id)
        project = self.repository.get_project(assembly.project_id)
        return sorted(
            (item for item in project.assets if item.parent_asset_id == asset_id),
            key=lambda item: (item.status != "pending_review", item.name),
        )

    def confirm_part(self, asset_id: str, changes: dict | None = None) -> Asset:
        """确认一个拆出来的零件：改好名字与类型，认定它确实是一个零件。

        确认这一下同时决定它进不进图谱 —— 拆件本身是机械的，零件名往往就是
        源文件里的 Body1 / Solid003；人工过一遍再入库，图谱里才是有意义的零件。
        """
        asset = self.repository.get_asset(asset_id)
        if not asset.parent_asset_id:
            raise ValidationError("只有从装配体拆出来的零件需要确认")
        if changes:
            asset = self.update_asset(asset_id, changes)
        asset.status = "confirmed"
        asset.metadata["confirmed"] = True
        asset.metadata["confirmed_at"] = utc_now()
        self.repository.update_asset(asset)
        # 确认之后才入图谱：挂到父件下面，层级才连得上
        self._publish_asset(self.repository.get_asset(asset_id))
        return self.repository.get_asset(asset_id)

    def publish_asset(self, asset_id: str) -> dict:
        """手动入库：作业跑完会自动入一次，这个接口是给"想重入一遍"用的。"""
        asset = self.repository.get_asset(asset_id)
        result = self._publish_asset(asset)
        if result is None:
            raise ValidationError("这个资产还没有成图或三维文件，入库之后也没法复用")
        return result

    def library_search(self, query: str = "", limit: int = 30) -> list[dict]:
        if self.library is None:
            return []
        return self.library.search(query, limit)

    def adopt_from_library(self, project_id: str, entry_id: str) -> Asset:
        """从素材库复用到项目里：建一个资产，把库里的图复制进来当参考图。

        复用的意义就是「不用重新出图」—— 同名资产上一次已经出过底图和六视图，
        这次直接拿来用。图要取一份进项目的文件区，不能直接引用库里的路径：
        库是跨项目共用的，被删或被换掉时项目里那份不该跟着变。
        """
        if self.library is None:
            raise CapabilityError("没有配置素材库")
        self.repository.get_project(project_id)
        row = next((x for x in self.library.load() if str(x.get("id")) == str(entry_id)), None)
        if row is None:
            raise NotFoundError("素材库里没有这条资产")
        name = str(row.get("name") or "").strip()
        if not name:
            raise ValidationError("这条素材没有名字，没法复用")
        library_kind = str(row.get("kind") or "equipment")

        asset = Asset(
            id=new_id("asset"), project_id=project_id,
            kind=LIBRARY_TO_KIND.get(library_kind, "equipment"),
            name=name, description=str(row.get("description") or ""),
            status="referenced", source_kind="library",
            metadata={
                "library_id": str(entry_id),
                "tags": str(row.get("tags") or ""),
                "from_library": True,
            },
        )
        self.repository.add_derived_assets(project_id, [asset])
        asset = self.repository.get_asset(asset.id)

        # 底图当外观参考，其余多角度图当正交参考 —— 六视图本来就是这个用途。
        # images 为空的旧条目就用 file 兜底，不能因为清单没建全就把这条素材废掉。
        candidates = list(row.get("images") or []) or ([row.get("file")] if row.get("file") else [])
        rels = [rel for rel in candidates if rel and self.library.resolve(rel) is not None][:8]
        for index, rel in enumerate(rels):
            source = self.library.resolve(rel)
            if source is None:
                continue
            role = "appearance" if index == 0 else "orthographic"
            with open(source, "rb") as stream:
                self.add_reference(asset.id, role, source.name, stream, source.stat().st_size)
            asset = self.repository.get_asset(asset.id)
        return asset

    def library_graph(self) -> dict:
        if self.graph is None:
            return {"nodes": [], "edges": [], "available": False}
        return self.graph.read()

    def _publish_asset(self, asset: Asset) -> dict | None:
        """图产生之后自动入库 + 入图：自动打标签，下次别的项目就能直接复用。

        没有成图但挂在父件下的（拆出来的零件）只入图、不入库：零件也是实体，图上得看得见
        「这个装配体拆出了哪些件」；但它没有图，进不了以图为主体的素材库。

        入库失败不该影响作业结果 —— 图已经落盘了，入库是锦上添花，不该因此把作业判失败。
        """
        if self.library is None and self.graph is None:
            return None
        images = self._library_images(asset)
        is_part = bool(asset.parent_asset_id)
        if not images and not (self.graph is not None and is_part):
            return None

        library_kind = KIND_TO_LIBRARY.get(str(asset.kind or ""), "equipment")
        row = None
        if self.library is not None and images:
            try:
                row = self.library.publish(
                    asset.name, asset.kind, asset.description, images, model_path=self._model_rel(asset),
                )
            except Exception as exc:
                print("[studio] 本地入库失败 %s：%s" % (asset.name, exc), flush=True)

        if self.graph is not None:
            try:
                row = row or {}
                # 图上的 id 统一按「类型 + 名字」算：局部用 asset.id 的话，
                # 零件关系就连不到父件（父件是按库 id 建的），层级会断
                # 图谱 id 一旦定下就跟着资产走：改名不该换节点 id，否则旧节点会变成孤儿，
                # 别人已经连上的 HAS_PART 关系也会一起断掉
                eid = str(row.get("id") or asset.metadata.get("graph_id") or entity_id(library_kind, asset.name))
                tag_list = [t for t in str(row.get("tags") or "").split(",") if t.strip()]
                if not tag_list:
                    tag_list = tags_for(asset.name, asset.kind, asset.description)
                self.graph.index_entity(
                    entity_id=eid, name=asset.name, kind=asset.kind, description=asset.description,
                    images=[(role, label, path) for role, label, path in images],
                    tags=tag_list, parent_id=self._entity_id_of(asset.parent_asset_id),
                    metadata={"library_kind": library_kind, "status": asset.status, "is_part": is_part},
                )
                row["graph_id"] = eid
                # 写回资产：前端要靠它把资产和图上那个中心节点对上，不然只能按名字猜
                asset.metadata["graph_id"] = eid
                asset.metadata["library_id"] = eid
                self.repository.update_asset(asset)
            except Exception as exc:
                print("[studio] 入图失败 %s：%s" % (asset.name, exc), flush=True)
        return row

    def _attach_library(self, asset_id: str, job: Job) -> None:
        """把入库结果记进作业输出：界面上能看见自动打出来的标签，也知道进没进库。"""
        try:
            published = self._publish_asset(self.repository.get_asset(asset_id))
        except Exception as exc:
            print("[studio] 入库异常 %s：%s" % (asset_id, exc), flush=True)
            return
        if published:
            job.output["library"] = {
                "id": published.get("id"),
                "name": published.get("name"),
                "tags": published.get("tags"),
                "images": len(published.get("images") or []),
            }

    def _entity_id_of(self, asset_id: str) -> str:
        """Studio 的 asset_id → 图上的 Entity id。父件也是按「类型 + 名字」算的，两边才对得上。"""
        if not asset_id:
            return ""
        try:
            parent = self.repository.get_asset(asset_id)
        except Exception:
            return ""
        library_kind = KIND_TO_LIBRARY.get(str(parent.kind or ""), "equipment")
        return entity_id(library_kind, parent.name)

    def _library_images(self, asset: Asset) -> list[tuple[str, str, Path]]:
        """入库的图与它在图上的角色：一张底图 + 六视图，各自是中心节点下的一个子节点。

        底图用最新那张效果图（给人看的就是它）；视图优先用几何六视图，
        没有再退回 3/4 等外观渲染图 —— 视图是给"下次复用"当外观依据的，
        有几张算几张，不凑数。
        """
        artifacts = list(asset.artifacts)
        concepts = [a for a in artifacts if a.kind == ARTIFACT_CONCEPT_VIEW]
        renders = [a for a in artifacts if a.kind == ARTIFACT_RENDER_VIEW]
        geometry = [a for a in artifacts if a.kind == ARTIFACT_GEOMETRY_VIEW]

        out: list[tuple[str, str, Path]] = []
        base = None
        if concepts:
            # 底图要用「完整外观」那张：剖面图是切开的样子，拿它当资产封面会让人认不出这是什么
            whole = [a for a in concepts if (a.metadata or {}).get("source") != "section"]
            base = self.files.resolve((whole or concepts)[-1].stored_path)
        elif renders:
            base = self.files.resolve(renders[0].stored_path)
        if base is not None and base.is_file():
            out.append(("base", "底图", base))

        if geometry:
            latest: dict[str, Path] = {}
            for item in geometry:
                direction = str((item.metadata or {}).get("direction") or "")
                if direction:
                    latest[direction] = self.files.resolve(item.stored_path)
            for direction in VIEW_ROLES:
                path = latest.get(direction)
                if path is not None and path.is_file():
                    out.append((direction, VIEW_LABELS[direction], path))
        elif renders:
            for item in renders:
                view = str((item.metadata or {}).get("view") or "")
                path = self.files.resolve(item.stored_path)
                if view and path.is_file():
                    out.append((view, view, path))
        return out

    def _model_rel(self, asset: Asset) -> str:
        existing = self._existing_model(asset)
        if existing is None:
            return ""
        try:
            return self.files.relative(existing)
        except Exception:
            return ""

    def _existing_model(self, asset: Asset) -> Path | None:
        supported = {".blend", ".glb", ".fbx", ".obj", ".stl"}
        for artifact in reversed(asset.artifacts):
            if artifact.kind in {"model", "source_model"}:
                path = self.files.resolve(artifact.stored_path)
                if path.suffix.lower() in supported and path.is_file():
                    return path
        return None

    def _job_progress(self, job: Job, status: str, stage: str, progress: int) -> None:
        job.status = status
        job.stage = stage
        job.progress = max(0, min(100, progress))
        self.repository.update_job(job)

    def _finish_job_error(self, job: Job, status: str, error: str) -> None:
        job.status = status
        job.stage = "能力缺失" if status == "blocked" else "执行失败"
        job.error = error[:4000]
        self.repository.update_job(job)
        if job.asset_id:
            try:
                asset = self.repository.get_asset(job.asset_id)
                asset.status = "blocked" if status == "blocked" else "failed"
                self.repository.update_asset(asset)
            except Exception:
                pass
