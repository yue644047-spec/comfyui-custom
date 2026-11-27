#!/usr/bin/env python
from __future__ import annotations

import json
import mimetypes
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from studio.domain import NotFoundError, StudioError, ValidationError
from studio.env import load_env
from studio.runtime import StudioRuntime


def _load_env() -> None:
    load_env()


class StudioHandler(BaseHTTPRequestHandler):
    runtime: StudioRuntime
    server_version = "StudioV2/0.1"

    def do_GET(self):
        try:
            self._get()
        except Exception as exc:
            self._error(exc)

    def do_POST(self):
        try:
            self._post()
        except Exception as exc:
            self._error(exc)

    def do_PATCH(self):
        try:
            self._patch()
        except Exception as exc:
            self._error(exc)

    def _get(self):
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        if path.startswith("/media/"):
            stored_path = unquote(path[len("/media/"):])
            target = self.runtime.files.resolve(stored_path)
            if not target.is_file():
                raise NotFoundError("文件不存在")
            content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
            if target.suffix.lower() == ".glb":
                content_type = "model/gltf-binary"
            return self._file(target, content_type, cache="private, max-age=3600")
        if path == "/api/v2/system/capabilities":
            return self._json(200, {"ok": True, "capabilities": self.runtime.service.capabilities()})
        # 素材库：图上是一个中心节点挂七个子节点，检索按名字/标签/描述。
        # 复用靠的就是这两个接口 —— 下次别的项目写到同一个名字，先搜一次就能拿到现成的图。
        if path == "/api/v2/library/graph":
            return self._json(200, {"ok": True, **self.runtime.service.library_graph()})
        if path == "/api/v2/library/search":
            query = parse_qs(parsed.query)
            text = query.get("q", [""])[0]
            try:
                limit = int(query.get("limit", ["30"])[0] or 30)
            except ValueError as exc:
                raise ValidationError("limit 必须是整数") from exc
            rows = self.runtime.service.library_search(text, max(1, min(200, limit)))
            return self._json(200, {"ok": True, "entries": rows, "count": len(rows)})
        if path == "/api/v2/projects":
            projects = [item.to_dict(include_detail=False) for item in self.runtime.service.list_projects()]
            return self._json(200, {"ok": True, "projects": projects})
        match = re.fullmatch(r"/api/v2/projects/([^/]+)", path)
        if match:
            project = self.runtime.service.get_project(unquote(match.group(1)))
            return self._json(200, {"ok": True, "project": project.to_dict()})
        match = re.fullmatch(r"/api/v2/assets/([^/]+)/parts", path)
        if match:
            parts = self.runtime.service.assembly_parts(unquote(match.group(1)))
            return self._json(200, {"ok": True, "parts": [item.to_dict() for item in parts]})
        if path == "/api/v2/jobs":
            query = parse_qs(parsed.query)
            project_id = query.get("project_id", [""])[0]
            try:
                limit = int(query.get("limit", ["50"])[0] or 50)
            except ValueError as exc:
                raise ValidationError("作业 limit 必须是整数") from exc
            jobs = [item.to_dict() for item in self.runtime.service.list_jobs(project_id, limit)]
            return self._json(200, {"ok": True, "jobs": jobs})
        match = re.fullmatch(r"/api/v2/jobs/([^/]+)", path)
        if match:
            job = self.runtime.service.get_job(unquote(match.group(1)))
            return self._json(200, {"ok": True, "job": job.to_dict()})
        raise NotFoundError("接口不存在")

    def _post(self):
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/")
        if path == "/api/v2/projects":
            body = self._json_body()
            project = self.runtime.service.create_project(body.get("name"), body.get("idea") or "")
            return self._json(201, {"ok": True, "project": project.to_dict()})
        match = re.fullmatch(r"/api/v2/projects/([^/]+)/(plan|develop|breakdown)", path)
        if match:
            project_id, action = unquote(match.group(1)), match.group(2)
            body = self._json_body()
            if action == "plan":
                project, warnings = self.runtime.service.plan_project(project_id, body.get("idea") or "")
            elif action == "develop":
                project, warnings = self.runtime.service.develop_project(project_id, body.get("idea") or "")
            else:
                project, warnings = self.runtime.service.breakdown_project(project_id)
            return self._json(200, {"ok": True, "project": project.to_dict(), "warnings": warnings})
        match = re.fullmatch(r"/api/v2/assets/([^/]+)/references", path)
        if match:
            size = self._content_length()
            query = parse_qs(parsed.query)
            role = query.get("role", ["appearance"])[0]
            filename = unquote(self.headers.get("X-Filename") or "reference")
            asset = self.runtime.service.add_reference(unquote(match.group(1)), role, filename, self.rfile, size)
            return self._json(201, {"ok": True, "asset": asset.to_dict()})
        match = re.fullmatch(r"/api/v2/assets/([^/]+)/model", path)
        if match:
            self._discard_optional_body()
            job = self.runtime.service.enqueue_model(unquote(match.group(1)))
            return self._json(202, {"ok": True, "job": job.to_dict()})
        # 逐零件确认：拆出来的零件先落在 pending_review，人工过一遍（改名/定类型）再入图谱
        match = re.fullmatch(r"/api/v2/assets/([^/]+)/confirm", path)
        if match:
            body = self._json_body()
            asset = self.runtime.service.confirm_part(unquote(match.group(1)), body or None)
            return self._json(200, {"ok": True, "asset": asset.to_dict()})
        # 作业跑完会自动入一次库；这个接口是给「想重入一遍」用的（比如改了描述想让标签重打）
        match = re.fullmatch(r"/api/v2/assets/([^/]+)/publish", path)
        if match:
            self._discard_optional_body()
            row = self.runtime.service.publish_asset(unquote(match.group(1)))
            return self._json(200, {"ok": True, "entry": row})
        # 复用：把素材库里已有的一条资产带进本项目（图取一份进来，不带路径引用）
        if path == "/api/v2/library/adopt":
            body = self._json_body()
            project_id = str(body.get("project_id") or "")
            entry_id = str(body.get("entry_id") or "")
            if not project_id or not entry_id:
                raise ValidationError("需要 project_id 与 entry_id")
            asset = self.runtime.service.adopt_from_library(project_id, entry_id)
            return self._json(201, {"ok": True, "asset": asset.to_dict()})
        # 两条生图链路：concept_image 用已上传的参考图当底图，render_image 先渲染模型再重绘。
        # 指令可以由调用方给，不写就用应用层的默认指令 —— 本机没有本地对话模型，不假装能自动写词。
        match = re.fullmatch(r"/api/v2/assets/([^/]+)/(concept_image|render_image|section_image)", path)
        if match:
            asset_id, action = unquote(match.group(1)), match.group(2)
            body = self._json_body()
            try:
                steps = max(4, min(60, int(body.get("steps") or 20)))
                seed = max(0, min(2 ** 31 - 1, int(body.get("seed") or 0)))
            except (TypeError, ValueError) as exc:
                raise ValidationError("steps 与 seed 必须是整数") from exc
            prompt = str(body.get("prompt") or "")
            if action == "concept_image":
                job = self.runtime.service.enqueue_reference_image(asset_id, prompt, steps, seed)
            elif action == "section_image":
                job = self.runtime.service.enqueue_section_image(asset_id, prompt, steps, seed)
            else:
                job = self.runtime.service.enqueue_model_image(asset_id, prompt, steps, seed)
            return self._json(202, {"ok": True, "job": job.to_dict()})
        match = re.fullmatch(r"/api/v2/projects/([^/]+)/imports", path)
        if match:
            size = self._content_length()
            query = parse_qs(parsed.query)
            parent_asset_id = query.get("asset_id", [""])[0]
            filename = unquote(self.headers.get("X-Filename") or "model")
            job = self.runtime.service.enqueue_import(unquote(match.group(1)), filename, self.rfile, size, parent_asset_id)
            return self._json(202, {"ok": True, "job": job.to_dict()})
        raise NotFoundError("接口不存在")

    def _patch(self):
        path = urlparse(self.path).path.rstrip("/")
        match = re.fullmatch(r"/api/v2/assets/([^/]+)", path)
        if not match:
            raise NotFoundError("接口不存在")
        asset = self.runtime.service.update_asset(unquote(match.group(1)), self._json_body())
        self._json(200, {"ok": True, "asset": asset.to_dict()})

    def parse_request(self):
        """跨站请求在分发前统一拒掉。

        落点必须是这里：`do_PATCH` 是从本类继承来的，写进 do_GET/do_POST 会漏掉
        9081 的 PATCH。只拦浏览器——没有 Origin / Sec-Fetch-Site 的 curl 和脚本
        照旧放行，与引擎层 create_origin_only_middleware 同一语义。
        """
        if not super().parse_request():
            return False
        if self._cross_site():
            self._json(403, {"ok": False, "error": "拒绝跨站请求"})
            self.wfile.flush()
            return False
        return True

    def _cross_site(self) -> bool:
        # CORS 简单请求不触发预检，浏览器不会替我们挡，只能服务端比对 Origin 与 Host
        if self.headers.get("Sec-Fetch-Site") == "cross-site":
            return True
        origin = self.headers.get("Origin")
        if not origin:
            return False
        parsed = urlparse(origin)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            return True                      # file:// 页面发来的 Origin: null 也算跨站
        return parsed.netloc.lower() != (self.headers.get("Host") or "").lower()

    def _json_body(self, limit: int = 1024 * 1024) -> dict:
        size = self._content_length(limit)
        if not size:
            return {}
        ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if ctype != "application/json":
            raise ValidationError("请求必须是 application/json")
        try:
            data = json.loads(self.rfile.read(size).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValidationError("请求 JSON 无法解析") from exc
        if not isinstance(data, dict):
            raise ValidationError("请求体必须是 JSON 对象")
        return data

    def _content_length(self, limit: int | None = None) -> int:
        raw = self.headers.get("Content-Length")
        if raw is None:
            raise ValidationError("请求缺少 Content-Length")
        try:
            size = int(raw)
        except ValueError as exc:
            raise ValidationError("Content-Length 无效") from exc
        if size < 0:
            raise ValidationError("Content-Length 无效")
        if limit is not None and size > limit:
            raise ValidationError("请求体过大")
        return size

    def _discard_optional_body(self):
        if self.headers.get("Content-Length") is None:
            return
        remaining = self._content_length(1024 * 1024)
        while remaining:
            chunk = self.rfile.read(min(remaining, 64 * 1024))
            if not chunk:
                raise ValidationError("请求体上传不完整")
            remaining -= len(chunk)

    def _file(self, path: Path, content_type: str, cache: str = "no-cache"):
        size = path.stat().st_size
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self._security_headers()
        self.end_headers()
        with open(path, "rb") as source:
            while True:
                chunk = source.read(1024 * 1024)
                if not chunk:
                    break
                self.wfile.write(chunk)

    def _json(self, status: int, payload: dict):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self._security_headers()
        self.end_headers()
        self.wfile.write(body)

    def _security_headers(self):
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        self.send_header("Referrer-Policy", "no-referrer")

    def _error(self, exc: Exception):
        if isinstance(exc, NotFoundError):
            status = 404
        elif isinstance(exc, ValidationError):
            status = 400
        elif isinstance(exc, StudioError):
            status = 409
        else:
            status = 500
        code = getattr(exc, "code", "internal_error")
        self._json(status, {"ok": False, "error": {"code": code, "message": str(exc)}})

    def log_message(self, fmt: str, *args):
        print("[%s] %s" % (self.log_date_time_string(), fmt % args), flush=True)


def main():
    _load_env()
    # 日志重定向到文件时用 UTF-8，和导演台、comfyui.log 保持同一种编码
    for stream in (sys.stdout, sys.stderr):
        if not stream.isatty() and hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    runtime = StudioRuntime()
    StudioHandler.runtime = runtime
    host = os.environ.get("STUDIO_HOST", "127.0.0.1")
    if host not in {"127.0.0.1", "localhost", "::1"}:
        raise ValueError("Studio v2 只允许监听本机回环地址")
    port = int(os.environ.get("STUDIO_PORT", "9082"))
    server = ThreadingHTTPServer((host, port), StudioHandler)
    server.daemon_threads = True
    print("Studio v2 API: http://%s:%d/api/v2/" % (host, port), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        runtime.close()


if __name__ == "__main__":
    main()
