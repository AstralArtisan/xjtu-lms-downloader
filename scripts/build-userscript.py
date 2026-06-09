"""把 content.js 拼上 Tampermonkey 元数据头，输出 dist/xjtu-lms-downloader.user.js。

用法：
    python scripts/build-userscript.py                # 用 manifest.json 里的 version
    python scripts/build-userscript.py 0.2.0          # 显式指定 version
    BUILD_USER=alice python scripts/build-userscript.py   # 覆盖 GitHub 用户名

GitHub Actions 在 tag push 时会用第二种形式调用，保证 @version 与 git tag 一致。
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONTENT_JS = ROOT / "content.js"
MANIFEST = ROOT / "manifest.json"
DIST_DIR = ROOT / "dist"
OUT_FILE = DIST_DIR / "xjtu-lms-downloader.user.js"

DEFAULT_USER = "AstralArtisan"  # 占位符；CI 会通过环境变量 BUILD_USER 覆盖

META_TEMPLATE = """// ==UserScript==
// @name         思源学堂课件下载助手
// @name:zh-CN   思源学堂课件下载助手
// @namespace    https://github.com/{user}/xjtu-lms-downloader
// @version      {version}
// @description  在西安交大思源学堂 LMS 课件页为每个附件追加 ⬇ 下载按钮，支持勾选/全选附件一键批量下载，并支持课程回放（lesson）的一键下载，无视老师是否开启下载。
// @description:zh-CN 在西安交大思源学堂 LMS 课件页为每个附件追加 ⬇ 下载按钮，支持勾选/全选附件一键批量下载，并支持课程回放（lesson）的一键下载，无视老师是否开启下载。
// @author       {user}
// @match        https://lms.xjtu.edu.cn/*
// @icon         https://lms.xjtu.edu.cn/favicon.ico
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      rms-v5.xjtu.edu.cn
// @connect      review-class.xjtu.edu.cn
// @license      MIT
// @homepageURL  https://github.com/{user}/xjtu-lms-downloader
// @supportURL   https://github.com/{user}/xjtu-lms-downloader/issues
// @updateURL    https://github.com/{user}/xjtu-lms-downloader/releases/latest/download/xjtu-lms-downloader.user.js
// @downloadURL  https://github.com/{user}/xjtu-lms-downloader/releases/latest/download/xjtu-lms-downloader.user.js
// ==/UserScript==

"""


def resolve_version(arg_version: str | None) -> str:
    if arg_version:
        return arg_version.lstrip("v")
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    return str(manifest.get("version", "0.0.0"))


def main() -> None:
    version = resolve_version(sys.argv[1] if len(sys.argv) > 1 else None)
    user = os.environ.get("BUILD_USER", DEFAULT_USER)

    body = CONTENT_JS.read_text(encoding="utf-8")
    header = META_TEMPLATE.format(version=version, user=user)

    DIST_DIR.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(header + body, encoding="utf-8", newline="\n")
    print(f"wrote {OUT_FILE}  (version={version}, user={user})")


if __name__ == "__main__":
    main()
