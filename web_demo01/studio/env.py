"""读 `web/.env`。

9081（导演台）和 9082（studio）各有一份实现，语义还不一样：一份「环境里是空串也
用 .env 的值」，另一份「只要有这个键就不动」。同一个 .env 被两个进程读成两种结果，
排障时最容易被误判成「配置没生效」。这里收成一份。

取值口径：环境变量不存在、或者是空串，都让 .env 补上 —— 空的等于没配。
"""

from __future__ import annotations

import os
from pathlib import Path

WEB_DIR = Path(__file__).resolve().parent.parent
ENV_FILE = WEB_DIR / ".env"


def load_env(path: Path | None = None) -> None:
    path = Path(path) if path else ENV_FILE
    try:
        text = path.read_text(encoding="utf-8-sig")
    except OSError:
        return
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip().lstrip("\ufeff")
        value = value.strip().strip('"').strip("'")
        if key and not os.environ.get(key):
            os.environ[key] = value
