from __future__ import annotations

import math
import re
from pathlib import Path
from typing import Any

from .domain import ASSET_KINDS, Asset, IntentResolution, PlanningError, Project, Shot, new_id
from .ports import StructuredModel


SCRIPT_SYSTEM = """你是影视与产品可视化编剧。把一句简单想法扩写成可直接交给导演和美术使用的中文脚本。
脚本必须有清楚的起承转合、可拍摄的动作、场景变化和声音信息；不要把抽象词当画面本身。
遇到“展望、潜力、突破、协同、增长、未来”等抽象表达，先写它在上下文中的具体含义，再用人物动作、空间变化、光线、物体状态或可验证的结果呈现。
不要虚构品牌数据、产品性能或事实性承诺。只返回 JSON：
{"title":"片名","logline":"一句话梗概","duration_seconds":60,"script":"完整可执行脚本"}"""


BREAKDOWN_SYSTEM = """你是分镜导演和 3D 资产主管。把脚本拆成镜头与可复用资产，并严格返回 JSON。
每个镜头必须包含时长、场景、构图、可见动作、运镜及其目的、背景音效、原文台词七项。台词必须与脚本原文一致，不能改写。运镜若没有叙事或情绪目的就用固定镜头。
每个镜头只能描述镜头里能看见或听见的内容。抽象词必须写进 abstract_resolutions：source_text 是原词，meaning 是本段真实含义，visible_evidence 是可见证据数组，shot_treatment 是镜头处理；有歧义就 needs_confirmation=true，不能自行编造商业事实。
资产要按可单独建模和复用的边界拆：人物、环境、产品、车辆、设备、道具、装配体或零件。不要把光线、情绪、镜头运动当资产。
只返回以下 JSON 结构：
{"shots":[{"number":1,"title":"","duration_seconds":5,"scene":"地点与日夜","composition":"景别、角度、构图法","action":"画面内可见动作与物件","camera":"运镜方式及其目的","sound":"环境声与音乐提示","dialogue":"原文台词或空字符串","shot_size":"中景","asset_names":[],"abstract_resolutions":[{"source_text":"","meaning":"","visible_evidence":[],"shot_treatment":"","confidence":0.8,"needs_confirmation":false}]}],"assets":[{"name":"","kind":"product","description":"外观、结构、材质、尺度","build_brief":"建模所需的明确结构"}]}"""


GEOMETRY_SYSTEM = """你是 Blender 工业白模建模师。根据资产描述和参考图，规划一个可编辑的低模 blockout。
只用 box、cylinder、sphere、cone、torus 五类基础体；坐标单位为米，Z 轴向上。把可分离结构拆成多个 primitive，尺寸必须为正数。
参考图只作为外形、比例、材质与结构依据；看不清的内部结构不能臆造。
只返回 JSON：{"summary":"","confidence":0.0,"needs_confirmation":false,"primitives":[{"name":"","type":"box","location":[0,0,0],"rotation_deg":[0,0,0],"size":[1,1,1],"color":[0.7,0.7,0.7,1]}]}"""


ABSTRACT_VISUALS = {
    "展望": ("面向尚未发生的未来目标", ["主体望向开阔远处", "前景留出通向远方的空间", "环境由暗到明"], "缓慢推近后拉开空间"),
    "潜力": ("尚未完全释放但已有可见基础的能力", ["从小规模原型切到可扩展结构", "未启用模块依次点亮"], "由细节移向完整系统"),
    "未来": ("当前行动将导向的下一阶段", ["当前场景与下一阶段成果形成因果衔接", "空间向前延伸"], "匹配剪辑连接现在与下一阶段"),
    "突破": ("跨过现有限制并产生可验证变化", ["阻塞状态被解除", "关键指标或结构发生前后对比"], "先压缩构图再快速打开"),
    "协同": ("多个主体交换信息并完成同一结果", ["不同模块的输入输出形成连续链路", "多人动作在同一结果处汇合"], "平移镜头串起各参与方"),
    "增长": ("规模、覆盖或产出持续增加", ["同口径对象按时间顺序增加", "容量由局部扩展到整体"], "固定机位呈现可比较变化"),
}


def _text(value: Any, limit: int = 4000) -> str:
    return str(value or "").strip()[:limit]


def _number(value: Any, default: float, low: float, high: float) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(result):
        return default
    return max(low, min(high, result))


def _kind(value: Any) -> str:
    aliases = {
        "角色": "character", "人物": "character", "场景": "environment", "环境": "environment",
        "产品": "product", "车辆": "vehicle", "设备": "equipment", "道具": "prop",
        "装配体": "assembly", "零件": "part",
    }
    raw = _text(value, 32).lower()
    raw = aliases.get(raw, raw)
    return raw if raw in ASSET_KINDS else "prop"


class CreativePlanner:
    def __init__(self, text_model: StructuredModel, vision_model: StructuredModel | None = None):
        self.text_model = text_model
        self.vision_model = vision_model or text_model

    def develop(self, idea: str) -> tuple[str, str, str]:
        idea = _text(idea, 12000)
        if not idea:
            raise PlanningError("想法不能为空")
        try:
            data = self.text_model.complete_json(SCRIPT_SYSTEM, "原始想法：\n" + idea)
            script = _text(data.get("script"), 100000)
            if not script:
                raise PlanningError("模型没有生成脚本")
            title = _text(data.get("title"), 100)
            logline = _text(data.get("logline"), 500)
            if title and not script.startswith("《"):
                script = "《%s》\n%s\n\n%s" % (title, logline, script)
            return script, "model:" + self.text_model.name, ""
        except Exception as exc:
            return self._fallback_script(idea), "rules", str(exc)

    def breakdown(self, project: Project) -> tuple[list[Shot], list[Asset], str, str]:
        if not project.script.strip():
            raise PlanningError("请先生成或填写脚本")
        try:
            raw = self.text_model.complete_json(BREAKDOWN_SYSTEM, "项目想法：\n%s\n\n脚本：\n%s" % (project.idea, project.script))
            shots, assets = self._normalize_breakdown(project, raw)
            if not shots:
                raise PlanningError("模型没有拆出镜头")
            return shots, assets, "model:" + self.text_model.name, ""
        except Exception as exc:
            shots, assets = self._fallback_breakdown(project)
            return shots, assets, "rules", str(exc)

    def geometry_plan(self, asset: Asset, reference_paths: list[Path]) -> tuple[dict[str, Any], str]:
        prompt = "资产名称：%s\n资产类型：%s\n描述：%s\n建模要求：%s" % (
            asset.name, asset.kind, asset.description, asset.build_brief,
        )
        try:
            raw = self.vision_model.complete_json(GEOMETRY_SYSTEM, prompt, reference_paths)
            plan = self._normalize_geometry(raw)
            if not plan["primitives"]:
                raise PlanningError("模型没有给出可建模的基础体")
            plan["planner"] = "model:" + self.vision_model.name
            return plan, ""
        except Exception as exc:
            plan = self._fallback_geometry(asset)
            plan["planner"] = "rules"
            return plan, str(exc)

    def _normalize_breakdown(self, project: Project, raw: dict[str, Any]) -> tuple[list[Shot], list[Asset]]:
        existing = {(item.kind, item.name.strip().lower()): item for item in project.assets}
        assets = []
        by_name: dict[str, Asset] = {}
        for item in (raw.get("assets") or [])[:200]:
            if not isinstance(item, dict):
                continue
            name = _text(item.get("name"), 160)
            if not name:
                continue
            kind = _kind(item.get("kind"))
            old = existing.get((kind, name.lower()))
            asset = Asset(
                id=old.id if old else new_id("asset"), project_id=project.id, kind=kind, name=name,
                description=_text(item.get("description"), 4000), build_brief=_text(item.get("build_brief"), 4000),
                status=old.status if old else "brief", source_kind=old.source_kind if old else "planned",
                parent_asset_id=old.parent_asset_id if old else "", references=old.references if old else [],
                artifacts=old.artifacts if old else [], metadata=old.metadata if old else {},
                created_at=old.created_at if old else project.updated_at,
            )
            assets.append(asset)
            by_name[name.strip().lower()] = asset

        shots = []
        for index, item in enumerate((raw.get("shots") or [])[:200], 1):
            if not isinstance(item, dict):
                continue
            action = _text(item.get("action"), 6000)
            if not action:
                continue
            resolutions = []
            for value in (item.get("abstract_resolutions") or [])[:20]:
                if not isinstance(value, dict):
                    continue
                source = _text(value.get("source_text"), 200)
                meaning = _text(value.get("meaning"), 1000)
                if source and meaning:
                    resolutions.append(IntentResolution(
                        source_text=source,
                        meaning=meaning,
                        visible_evidence=[_text(entry, 500) for entry in value.get("visible_evidence") or [] if _text(entry, 500)][:12],
                        shot_treatment=_text(value.get("shot_treatment"), 1000),
                        confidence=_number(value.get("confidence"), 0.7, 0, 1),
                        needs_confirmation=bool(value.get("needs_confirmation")),
                    ))
            asset_ids = []
            for name in item.get("asset_names") or []:
                asset = by_name.get(_text(name, 160).lower())
                if asset and asset.id not in asset_ids:
                    asset_ids.append(asset.id)
            shots.append(Shot(
                id=new_id("shot"), number=index, title=_text(item.get("title"), 200) or "镜头 %d" % index,
                duration_seconds=_number(item.get("duration_seconds"), 5, 0.5, 60), action=action,
                scene=_text(item.get("scene"), 300), composition=_text(item.get("composition"), 500),
                sound=_text(item.get("sound"), 1000),
                dialogue=_text(item.get("dialogue"), 4000), shot_size=_text(item.get("shot_size"), 64) or "中景",
                camera=_text(item.get("camera"), 160) or "固定镜头",
                visual_prompt=action,
                asset_ids=asset_ids, abstract_resolutions=resolutions,
            ))
        return shots, assets

    def _fallback_script(self, idea: str) -> str:
        return """《概念短片》
核心表达：%s

【开场 0–8 秒】
从一个能代表当前状态的具体细节开始。环境声先出现，主体进入画面，观众立刻知道“现在是什么状态”。

【建立 8–25 秒】
主体开始行动。用连续、可观察的步骤展示问题、限制或需求，不用口号替代动作。

【变化 25–45 秒】
关键动作触发变化：结构、空间或协作关系逐步展开。每个变化都保留前后因果，让“潜力”由尚未启用的能力变成可见结果。

【收束 45–60 秒】
回到主体。画面从局部拉到完整环境，留下明确的下一步方向；若表达“展望”，让主体面对被照亮的前方，并以已经发生的成果作为依据。

旁白：%s""" % (idea, idea)

    def _fallback_breakdown(self, project: Project) -> tuple[list[Shot], list[Asset]]:
        chunks = []
        for part in re.split(r"\n+|(?<=[。！？])", project.script):
            part = part.strip()
            if len(part) < 4 or re.match(r"^(《.*》|【.*】|核心表达[:：]|旁白[:：])", part):
                continue
            chunks.append(part)
        chunks = chunks[:12] or [project.idea]
        assets = [
            Asset(id=new_id("asset"), project_id=project.id, kind="product", name="核心主体",
                  description="承载项目核心表达的主体；需根据参考图确认外观、比例与材质。", build_brief="先制作可替换的低模 blockout。"),
            Asset(id=new_id("asset"), project_id=project.id, kind="environment", name="主场景",
                  description="脚本主要发生空间；需明确尺度、出入口、主要光源与地面材质。", build_brief="按镜头所需范围建模。"),
        ]
        shots = []
        for index, action in enumerate(chunks, 1):
            resolutions = []
            for word, (meaning, evidence, treatment) in ABSTRACT_VISUALS.items():
                if word in action or (index == 1 and word in project.idea):
                    resolutions.append(IntentResolution(word, meaning, evidence, treatment, 0.55, True))
            shots.append(Shot(
                id=new_id("shot"), number=index, title="镜头 %d" % index, duration_seconds=5,
                scene="主场景 · 时间待确认", composition="%s，三分构图" % ("特写" if index == 1 else "中景"),
                action=action, camera="固定镜头；保持动作因果清晰", sound="现场环境声；音乐随动作推进",
                visual_prompt=action, asset_ids=[item.id for item in assets],
                abstract_resolutions=resolutions,
            ))
        return shots, assets

    @staticmethod
    def _normalize_geometry(raw: dict[str, Any]) -> dict[str, Any]:
        primitives = []
        allowed = {"box", "cylinder", "sphere", "cone", "torus"}
        for index, item in enumerate((raw.get("primitives") or [])[:200], 1):
            if not isinstance(item, dict):
                continue
            kind = _text(item.get("type"), 32).lower()
            if kind not in allowed:
                continue
            def vector(name: str, default: list[float], low: float, high: float) -> list[float]:
                values = item.get(name) if isinstance(item.get(name), list) else default
                return [_number(values[i] if i < len(values) else default[i], default[i], low, high) for i in range(3)]
            color_values = item.get("color") if isinstance(item.get("color"), list) else [0.65, 0.68, 0.72, 1]
            color = [_number(color_values[i] if i < len(color_values) else 1, 1, 0, 1) for i in range(4)]
            primitives.append({
                "name": _text(item.get("name"), 100) or "part_%03d" % index,
                "type": kind,
                "location": vector("location", [0, 0, 0], -100, 100),
                "rotation_deg": vector("rotation_deg", [0, 0, 0], -3600, 3600),
                "size": vector("size", [1, 1, 1], 0.001, 100),
                "color": color,
            })
        return {
            "summary": _text(raw.get("summary"), 1000),
            "confidence": _number(raw.get("confidence"), 0.5, 0, 1),
            "needs_confirmation": bool(raw.get("needs_confirmation")),
            "primitives": primitives,
        }

    @staticmethod
    def _fallback_geometry(asset: Asset) -> dict[str, Any]:
        if asset.kind in {"character", "vehicle"}:
            primitives = [
                {"name": "body", "type": "box", "location": [0, 0, 0.75], "rotation_deg": [0, 0, 0], "size": [0.8, 1.6, 1.2], "color": [0.55, 0.6, 0.65, 1]},
                {"name": "top", "type": "box", "location": [0, 0, 1.55], "rotation_deg": [0, 0, 0], "size": [0.65, 0.9, 0.45], "color": [0.45, 0.5, 0.56, 1]},
            ]
        else:
            primitives = [{"name": "blockout", "type": "box", "location": [0, 0, 0.5], "rotation_deg": [0, 0, 0], "size": [1, 1, 1], "color": [0.58, 0.62, 0.66, 1]}]
        return {"summary": "缺少可用视觉模型，生成占位白模；需人工确认比例。", "confidence": 0.2, "needs_confirmation": True, "primitives": primitives}
