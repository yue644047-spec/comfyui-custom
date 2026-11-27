from __future__ import annotations

import os
from pathlib import Path

from .application import StudioService
from .infrastructure.blender import BlenderCliAutomation
from .infrastructure.cad import CadImportRouter, FreeCadAutomation, MaxConversionAutomation
from .infrastructure.comfy import ComfyImageGenerator
from .infrastructure.files import LocalFileStore
from .infrastructure.graph import Neo4jAssetGraph
from .infrastructure.library import LocalAssetLibrary
from .infrastructure.ollama import OllamaStructuredModel
from .infrastructure.repository import SQLiteProjectRepository
from .planning import CreativePlanner


class StudioRuntime:
    def __init__(self, data_dir: Path | None = None):
        web_dir = Path(__file__).resolve().parents[1]
        root = Path(data_dir or os.environ.get("STUDIO_DATA_DIR") or (web_dir / "studio_data")).resolve()
        repository = SQLiteProjectRepository(root / "studio.sqlite3")
        files = LocalFileStore(root / "files")
        ollama_url = os.environ.get("STUDIO_OLLAMA_URL", "http://127.0.0.1:11434")
        text_model = OllamaStructuredModel(ollama_url, os.environ.get("STUDIO_LLM_MODEL", "qwen3:8b"))
        vision_model = OllamaStructuredModel(ollama_url, os.environ.get("STUDIO_VISION_MODEL", "qwen3-vl:8b"))
        planner = CreativePlanner(text_model, vision_model)
        blender = BlenderCliAutomation(os.environ.get("STUDIO_BLENDER_EXE", ""))
        freecad = FreeCadAutomation(os.environ.get("STUDIO_FREECAD_EXE", ""))
        max_converter = MaxConversionAutomation(os.environ.get("STUDIO_MAX_CONVERTER", ""))
        cad = CadImportRouter(blender, freecad, max_converter)
        comfy = ComfyImageGenerator(os.environ.get("STUDIO_COMFY_URL", "http://127.0.0.1:8188"))
        # 素材库和导演台共用同一份：图放 ComfyUI 的 assets/，条目与标签用 web/ 下那两个 json。
        # 不共用的话，两边各存一份，同一个资产在库里会是两条互不相识的记录，跨项目复用就断了。
        library = LocalAssetLibrary(
            assets_dir=Path(os.environ.get("STUDIO_ASSETS_DIR") or (web_dir.parent / "assets")),
            library_file=Path(os.environ.get("STUDIO_LIBRARY_FILE") or (web_dir / "asset_library.json")),
            tags_file=Path(os.environ.get("STUDIO_TAGS_FILE") or (web_dir / "assets_tags.json")),
        )
        graph = Neo4jAssetGraph()
        self.data_dir = root
        self.files = files
        self.library = library
        self.graph = graph
        self.service = StudioService(repository, files, planner, blender, cad, comfy, library, graph)

    def close(self) -> None:
        self.service.close()
