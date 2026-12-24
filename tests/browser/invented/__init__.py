"""Invented lamps and motion sensors for the end-to-end test. They switch nothing.

A real device keeps its power state across a restart of Home Assistant and can be asked what
it was told. Both are needed to judge the player, so both are written to the config directory.
"""

from __future__ import annotations

import json
from pathlib import Path

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant

DOMAIN = "invented"
PLATFORMS = [Platform.BINARY_SENSOR, Platform.LIGHT]


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    def read() -> tuple[list[dict], dict]:
        devices = json.loads(Path(hass.config.path("invented.json")).read_text())
        state = Path(hass.config.path("invented_state.json"))
        return devices, json.loads(state.read_text()) if state.exists() else {}

    hass.data[DOMAIN] = await hass.async_add_executor_job(read)
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    return True
