"""素材库 JSON 的跨进程写锁。

`asset_library.json` 与 `assets_tags.json` 同时被 9081（导演台）和 9082（studio）两个
进程读-改-写。进程内的 threading.Lock 只挡得住自己进程里的线程，挡不住另一个进程：
两边各自拿旧快照算完再落盘，谁后写谁就把对方的更新盖掉。
这里用 O_CREAT|O_EXCL 建锁文件做跨进程互斥；进程被杀留下的旧锁超过 STALE 秒自动作废。
"""

from __future__ import annotations

import os
import threading
import time

STALE = 30.0        # 锁文件多久没动就当作进程已崩
TIMEOUT = 10.0      # 等锁的上限，超时抛错让用户重试，不无限挂住请求


class FileLock:
    def __init__(self, path):
        self.path = str(path) + ".lock"
        self._thread = threading.Lock()
        self._fd = -1

    def __enter__(self):
        self._thread.acquire()
        try:
            return self._acquire()
        except BaseException:
            self._thread.release()
            raise

    def _acquire(self):
        deadline = time.time() + TIMEOUT
        while True:
            try:
                self._fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.write(self._fd, str(os.getpid()).encode())
                return self
            except FileExistsError:
                if self._expire() or time.time() < deadline:
                    time.sleep(0.05)
                    continue
                raise TimeoutError("素材库正被另一个进程写入，请稍后重试")

    def _expire(self) -> bool:
        try:
            if time.time() - os.path.getmtime(self.path) > STALE:
                os.remove(self.path)
                return True
        except OSError:
            pass
        return False

    def __exit__(self, *exc):
        try:
            os.close(self._fd)
        except OSError:
            pass
        try:
            os.remove(self.path)
        except OSError:
            pass
        self._thread.release()
        return False
