"""Lamps of four abilities. Every command is appended to invented_commands.jsonl."""

from __future__ import annotations

import json
import os
from pathlib import Path
import threading
import time

from homeassistant.components.light import ColorMode, LightEntity, LightEntityFeature
from homeassistant.helpers.device_registry import DeviceInfo

from . import DOMAIN

# Many lamps are told something at once, each writes from its own thread.
LOCK = threading.Lock()

MODES = {
    "color": {ColorMode.HS, ColorMode.COLOR_TEMP},
    "temp": {ColorMode.COLOR_TEMP},
    "bright": {ColorMode.BRIGHTNESS},
    "onoff": {ColorMode.ONOFF},
}


async def async_setup_entry(hass, entry, add):
    devices, state = hass.data[DOMAIN]
    add(Lamp(d, state.get(d["id"], {})) for d in devices if d["kind"] in MODES)


class Lamp(LightEntity):
    _attr_should_poll = False
    _attr_min_color_temp_kelvin = 2200
    _attr_max_color_temp_kelvin = 6500

    def __init__(self, device, known):
        self.entity_id = f"light.{device['id']}"
        self._key = device["id"]
        self._attr_unique_id = device["id"]
        self._attr_name = device["name"]
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN, device["id"])}, name=device["name"])
        self._attr_available = not device.get("unavailable", False)
        self._attr_supported_color_modes = MODES[device["kind"]]
        if device["kind"] != "onoff":
            self._attr_supported_features = LightEntityFeature.TRANSITION
        self._attr_is_on = known.get("on", False)
        self._attr_brightness = known.get("brightness", 255)
        self._attr_color_temp_kelvin = known.get("kelvin", 3000)
        self._attr_hs_color = tuple(known.get("hs", (30, 50)))
        first = {"color": ColorMode.COLOR_TEMP, "temp": ColorMode.COLOR_TEMP, "bright": ColorMode.BRIGHTNESS, "onoff": ColorMode.ONOFF}
        self._attr_color_mode = first[device["kind"]]

    async def async_turn_on(self, **data):
        self._attr_is_on = True
        self._attr_brightness = data.get("brightness", self._attr_brightness)
        if "hs_color" in data:
            self._attr_hs_color, self._attr_color_mode = data["hs_color"], ColorMode.HS
        if "color_temp_kelvin" in data:
            self._attr_color_temp_kelvin, self._attr_color_mode = data["color_temp_kelvin"], ColorMode.COLOR_TEMP
        await self._record("turn_on", data)

    async def async_turn_off(self, **data):
        self._attr_is_on = False
        await self._record("turn_off", data)

    async def _record(self, service, data):
        def write():
            with LOCK:
                _write()

        def _write():
            state = Path(self.hass.config.path("invented_state.json"))
            all_of = self.hass.data[DOMAIN][1]
            all_of[self._key] = {"on": self._attr_is_on, "brightness": self._attr_brightness, "kelvin": self._attr_color_temp_kelvin, "hs": list(self._attr_hs_color)}
            new = state.with_suffix(".new")
            new.write_text(json.dumps(dict(all_of)))
            os.replace(new, state)
            with Path(self.hass.config.path("invented_commands.jsonl")).open("a") as log:
                log.write(json.dumps({"at": time.time(), "lamp": self.entity_id, "service": service, "data": data}) + "\n")

        self.async_write_ha_state()
        await self.hass.async_add_executor_job(write)
