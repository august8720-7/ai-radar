"""Start or reuse the personal desk without disturbing the older application."""
from __future__ import annotations

import argparse
import http.client
import json
import os
import socket
import subprocess
import sys
import time
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HOST = "127.0.0.1"
PORTS = (8011, 8017)


def occupied(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            sock.bind((HOST, port))
            return False
        except OSError:
            return True


def existing(port):
    if not occupied(port):
        return False
    connection = http.client.HTTPConnection(HOST, port, timeout=1.5)
    try:
        connection.request("GET", "/api/ready")
        response = connection.getresponse()
        data = json.loads(response.read(1024)) if response.status==200 else {}
        return data.get("service")=="ai-radar-finance" and data.get("resident") is True
    except (OSError, ValueError, AttributeError, http.client.HTTPException):
        return False
    finally:
        connection.close()


def run():
    for port in PORTS:
        if existing(port):
            return port
    port = next((n for n in PORTS if not occupied(n)), None)
    if not port:
        raise RuntimeError("两个本机地址都被其他程序占用，已有程序未改动。")
    cache = ROOT / ".runtime" / "finance"
    cache.mkdir(parents=True, exist_ok=True)
    flags = (subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP) if os.name == "nt" else 0
    with (cache / "web.log").open("ab") as out:
        process = subprocess.Popen(
            [sys.executable, "-B", "-X", "utf8", str(Path(__file__).resolve()), "--supervise", str(port)],
            cwd=ROOT, creationflags=flags, start_new_session=os.name != "nt",
            stdin=subprocess.DEVNULL, stdout=out, stderr=out,
        )
    for _ in range(160):
        time.sleep(.2)
        if existing(port):
            return port
        if process.poll() is not None:
            break
    raise RuntimeError("本机服务没有就绪，请查看项目运行目录里的启动记录。")


def supervise(port):
    """An ordinary local process, not a separate poller. Stop on intentional shutdown."""
    flags = subprocess.CREATE_NO_WINDOW if os.name=="nt" else 0
    attempts = 0
    while True:
        if any(existing(p) for p in PORTS) or occupied(port):
            return 0
        since=time.monotonic()
        child=subprocess.Popen(
            [sys.executable,"-B","-X","utf8","-m","ai_radar.finance","--port",str(port)],
            cwd=ROOT,creationflags=flags,stdin=subprocess.DEVNULL)
        code=child.wait()
        if code == 0:
            return 0
        attempts=1 if time.monotonic()-since>180 else attempts+1
        if attempts>6:
            return 1
        time.sleep(min(60, 2**attempts))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--reader", action="store_true")
    parser.add_argument("--supervise",type=int,choices=PORTS,help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        if args.supervise:
            return supervise(args.supervise)
        port = run()
        url = f"http://{HOST}:{port}/" + ("reader" if args.reader else "")
        if sys.stdout:
            print("投研雷达已就绪", url)
        if not args.no_browser:
            webbrowser.open(url)
        return 0
    except (OSError, RuntimeError) as error:
        if sys.stderr:
            print(f"无法打开投研雷达。{error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
