"""Read only the watch section, independently of the legacy application and its credentials."""
from pathlib import Path

import yaml

from .records import clean

GROUPS = (("companies", "company"), ("people", "person"), ("models", "model"), ("keywords", "theme"))
TOPICS = {}
ORGS = {}


def profile(root: Path) -> dict:
    file = root / "config.local.yaml"
    if not file.is_file():
        file = root / "config.example.yaml"
    result = {"watch": [], "exclude": [], "warning": "", "example": file.name == "config.example.yaml"}
    if not file.is_file():
        result["warning"] = "未找到关注配置，可以直接添加关注。"
        return result
    try:
        old = yaml.safe_load(file.read_text("utf-8-sig"))["watch"]
        for key, kind in GROUPS:
            for x in old.get(key, []):
                code = clean(x["id"], 80)
                name = clean(x.get("name"), 80)
                aliases = [clean(v, 80) for v in x.get("aliases", [])]
                patterns = list(x.get("patterns", []))
                if kind == "company":
                    aliases.extend(ORGS.get(code, []))
                if kind == "theme":
                    name = name or TOPICS.get(code) or (code if x.get("regex") else clean(x["pattern"], 80))
                    if x.get("regex"):
                        patterns.append(x["pattern"])
                    else:
                        aliases.append(clean(x["pattern"], 80))
                if name and code:
                    result["watch"].append({
                        "id": kind + ":" + code, "name": name, "kind": kind, "aliases": list(dict.fromkeys(aliases)),
                        "patterns": [p for p in patterns if isinstance(p, str) and 0 < len(p) <= 400],
                        "parent": "company:" + x["company"] if x.get("company") else "",
                        "needsContext": bool(x.get("requires_subject")), "ticker": clean(x.get("ticker"), 32),
                    })
        result["exclude"] = [clean(v, 80) for v in old.get("exclude", []) if isinstance(v, str)]
        if result["example"]:
            result["warning"] = "当前使用示例关注清单，可在管理关注中调整。"
    except (ValueError, OSError, KeyError, TypeError, AttributeError, yaml.YAMLError):
        result["warning"] = "关注配置读取不完整，已保留原件。"
    return result
