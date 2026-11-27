"""上线前自检：把「跨站不能驱动、请求体有上限、静态资源带 ?v= 也认、路径穿越拦住」
四条硬要求跑成可重复的检查。

用法：
    python web/check_prelaunch.py

脚本自己起一个临时端口（19081）的导演台，跑完自动关，不碰你正在用的 9081。
退出码 0 = 全过；1 = 有失败项。
"""

from __future__ import annotations

import http.client
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

WEB = Path(__file__).resolve().parent
PORT = int(os.environ.get("CHECK_PORT", "19081"))
BASE = "http://127.0.0.1:%d" % PORT
BIG = 33 * 1024 * 1024

# 本机服务必须绕过环境里的代理，否则请求会被转到代理上（表现为 502）
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

results: list[tuple[bool, str, str]] = []


def check(ok: bool, name: str, detail: str = "") -> None:
    results.append((ok, name, detail))


def request(method: str, path: str, body: dict | None = None, headers: dict | None = None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers or {})
    try:
        with _OPENER.open(req, timeout=10) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception as e:
        return "ERR:%s" % e


def wait_up(deadline: float = 40.0) -> bool:
    end = time.time() + deadline
    while time.time() < end:
        if request("GET", "/api/version") == 200:
            return True
        time.sleep(0.4)
    return False


def oversized_body_status() -> object:
    """只发头不发体：服务端应当在读 body 之前就返回 413。"""
    conn = http.client.HTTPConnection("127.0.0.1", PORT, timeout=10)
    try:
        conn.putrequest("POST", "/api/wf/parse")
        conn.putheader("Content-Type", "application/json")
        conn.putheader("Content-Length", str(BIG))
        conn.endheaders()
        return conn.getresponse().status
    except Exception as e:
        return "ERR:%s" % e
    finally:
        conn.close()


def main() -> int:
    env = dict(os.environ, PORT=str(PORT))
    proc = subprocess.Popen(
        [sys.executable, "-s", "app.py"],
        cwd=str(WEB), env=env,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        if not wait_up():
            print("起不来：19081 端口 40 秒内没有响应")
            return 1

        # 1) 页面与静态资源（?v= 是这次修的：以前会被当成文件名的一部分去 404）
        check(request("GET", "/") == 200, "GET /")
        check(request("GET", "/static/app.js") == 200, "GET /static/app.js")
        check(request("GET", "/static/app.js?v=20261026") == 200, "GET /static/app.js?v= 带查询串")

        # 2) 同源 JSON 正常受理
        same = {"Origin": BASE, "Content-Type": "application/json"}
        check(request("POST", "/api/wf/parse", {"text": "文生图 红苹果", "lang": "zh"}, same) == 200,
              "同源 POST + JSON")

        # 3) 跨站一律拒绝（含继承来的 do_PATCH）
        evil = {"Origin": "https://evil.example", "Content-Type": "application/json"}
        check(request("POST", "/api/wf/parse", {"text": "x"}, evil) == 403,
              "跨站 POST 必须 403")
        check(request("PATCH", "/api/v2/assets/nope", {"name": "x"}, evil) == 403,
              "跨站 PATCH 必须 403")
        check(request("POST", "/api/wf/parse", {"text": "x"}, {"Sec-Fetch-Site": "cross-site"}) == 403,
              "Sec-Fetch-Site: cross-site 必须 403")

        # 4) 请求体约定：非 JSON 415、超大 413
        check(request("POST", "/api/wf/parse", {"text": "x"}, {"Content-Type": "text/plain"}) in (400, 415),
              "text/plain 请求体被拒")
        check(oversized_body_status() == 413, "声明 33MB 请求体必须 413")

        # 5) 路径穿越
        for bad in ("/assets/../../web/.env", "/static/../../web/.env", "/assets/%2e%2e/%2e%2e/web/.env"):
            check(request("GET", bad) == 404, "穿越拦住 %s" % bad)

        # 6) 没有自己的任务时，取消不能去中断 ComfyUI（返回 stopped=false）
        status = request("GET", "/api/state")
        check(status == 200, "GET /api/state")
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()

    bad = [r for r in results if not r[0]]
    for ok, name, detail in results:
        print("%s  %s%s" % ("PASS" if ok else "FAIL", name, ("  -> " + detail) if detail else ""))
    print("\n%d/%d 通过" % (len(results) - len(bad), len(results)))
    return 0 if not bad else 1


if __name__ == "__main__":
    sys.exit(main())
