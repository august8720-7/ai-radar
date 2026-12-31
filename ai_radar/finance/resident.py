"""Hold a process-scoped lease so a second port cannot run a second sender."""
from __future__ import annotations

import os
from pathlib import Path


class Lease:
    def __init__(self, directory: Path):
        self.file=directory/"reader.lock"
        self.stream=None

    def acquire(self):
        self.file.parent.mkdir(exist_ok=True,parents=True)
        stream=self.file.open("a+b")
        try:
            if not stream.tell():
                stream.write(b"1")
                stream.flush()
            stream.seek(0)
            if os.name=="nt":
                import msvcrt
                msvcrt.locking(stream.fileno(),msvcrt.LK_NBLCK,1)
            else:
                import fcntl
                fcntl.flock(stream,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except OSError:
            stream.close()
            raise RuntimeError("已有后台服务正在使用这个运行目录，未另开采集或推送。") from None
        self.stream=stream

    def release(self):
        if self.stream:
            self.stream.close()
            self.stream=None
