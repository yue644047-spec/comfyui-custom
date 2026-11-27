from __future__ import annotations

import base64
import json
import re
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

from ..domain import CapabilityError, PlanningError


class OllamaStructuredModel:
    def __init__(self, base_url: str, model: str, timeout: int = 240):
        self.base_url = base_url.rstrip("/")
        self.name = model
        self.timeout = timeout
        host = (urlparse(self.base_url).hostname or "").lower()
        if host not in {"127.0.0.1", "localhost", "::1"}:
            raise ValueError("Studio v2 只连接本机模型服务")

    def available(self) -> tuple[bool, str]:
        try:
            data = self._request("/api/tags", None, 3)
            models = [str(item.get("name") or "") for item in data.get("models") or []]
            if self.name in models or any(item.split(":", 1)[0] == self.name.split(":", 1)[0] for item in models):
                return True, "本地模型已就绪"
            return False, "Ollama 在线，但没有模型 %s" % self.name
        except Exception as exc:
            return False, "Ollama 不可用：%s" % exc

    def complete_json(self, system: str, user: str, images: list[Path] | None = None) -> dict:
        ok, detail = self.available()
        if not ok:
            raise CapabilityError(detail)
        user_message = {"role": "user", "content": user}
        if images:
            encoded = []
            for path in images[:6]:
                if path.stat().st_size > 24 * 1024 * 1024:
                    continue
                encoded.append(base64.b64encode(path.read_bytes()).decode("ascii"))
            if encoded:
                user_message["images"] = encoded
        payload = {
            "model": self.name,
            "stream": False,
            "format": "json",
            "options": {"temperature": 0.2},
            "messages": [{"role": "system", "content": system}, user_message],
        }
        try:
            data = self._request("/api/chat", payload, self.timeout)
        except Exception as exc:
            raise PlanningError("本地模型调用失败：%s" % exc) from exc
        content = str((data.get("message") or {}).get("content") or "").strip()
        if not content:
            raise PlanningError("本地模型返回了空内容")
        try:
            parsed = json.loads(content)
        except json.JSONDecodeError:
            fenced = re.sub(r"^```(?:json)?\s*|\s*```$", "", content, flags=re.I | re.S).strip()
            start, end = fenced.find("{"), fenced.rfind("}")
            if start < 0 or end <= start:
                raise PlanningError("本地模型没有返回 JSON 对象")
            try:
                parsed = json.loads(fenced[start:end + 1])
            except json.JSONDecodeError as exc:
                raise PlanningError("本地模型返回的 JSON 无法解析：%s" % exc) from exc
        if not isinstance(parsed, dict):
            raise PlanningError("本地模型返回格式应为 JSON 对象")
        return parsed

    def _request(self, path: str, payload: dict | None, timeout: int) -> dict:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8") if payload is not None else None
        request = urllib.request.Request(
            self.base_url + path,
            data=body,
            headers={"Content-Type": "application/json"} if body is not None else {},
            method="POST" if body is not None else "GET",
        )
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:500]
            raise RuntimeError("HTTP %d：%s" % (exc.code, detail)) from exc
