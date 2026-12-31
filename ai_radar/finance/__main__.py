from __future__ import annotations

import argparse
import logging
from pathlib import Path

import uvicorn

from .app import create_app


def main():
    parser = argparse.ArgumentParser(description="个人金融投研雷达")
    parser.add_argument("--port", type=int, default=8011)
    args = parser.parse_args()
    # Protect query strings, private URLs and provider credentials from library request logs.
    for name in ("httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.WARNING)
    uvicorn.run(create_app(Path.cwd()), host="127.0.0.1", port=args.port, access_log=False, proxy_headers=False)


if __name__ == "__main__":
    main()
