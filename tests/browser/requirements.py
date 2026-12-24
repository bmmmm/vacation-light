"""Print the requirements of every integration that the throwaway instance loads."""

import json
from pathlib import Path

from homeassistant import bootstrap
import homeassistant.components

ROOT = Path(homeassistant.components.__path__[0])
# What configuration.yaml names, and the platforms behind the invented lamps.
CONFIGURED = {"http", "frontend", "api", "websocket_api", "config", "history", "recorder", "logger", "light", "binary_sensor", "button", "group", "onboarding"}

todo = CONFIGURED | bootstrap.CORE_INTEGRATIONS | bootstrap.DEFAULT_INTEGRATIONS | bootstrap.LOGGING_AND_HTTP_DEPS_INTEGRATIONS
seen: set[str] = set()
needed: set[str] = set()
while todo:
    domain = todo.pop()
    seen.add(domain)
    manifest = json.loads((ROOT / domain / "manifest.json").read_text())
    needed |= set(manifest.get("requirements", []))
    todo |= set(manifest.get("dependencies", []) + manifest.get("after_dependencies", [])) - seen
print("\n".join(sorted(needed)))
