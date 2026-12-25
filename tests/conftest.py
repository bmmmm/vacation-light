"""Two invented lamps, invented evenings and a clock that jumps."""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed

from custom_components.vacation_light.const import DOMAIN
from homeassistant.exceptions import HomeAssistantError

ZONE = ZoneInfo("Europe/Berlin")
DESK, HALL = "light.desk", "light.hall"
H = 3600
SETUP = {"home": {"rooms": [], "lamps": []}, "params": {"seed": 1}}


def night(date: str, *commands: list[Any]) -> dict[str, Any]:
    return {"date": date, "commands": list(commands)}


def plan(*nights: dict[str, Any]) -> dict[str, Any]:
    return {"lamps": [DESK, HALL], "nights": list(nights)}


# Desk on at 18:00, dimmed at 20:00, off at 23:00. Hall on at 19:00, off at 19:05.
def evening(date: str) -> dict[str, Any]:
    return night(
        date,
        [18 * H, 0, 4, 200, [20.5, 60.0]],
        [19 * H, 1, 0, 100, 2700],
        [19 * H + 300, 1, 0, 0, None],
        [20 * H, 0, 60, 50, 2200],
        [23 * H, 0, 4, 0, None],
    )


def two() -> dict[str, Any]:  # a new one every time, the player uses its plan up
    return plan(evening("2026-07-01"), evening("2026-07-02"))


class Lamps:
    """Two lamps that remember what they were told."""

    obey = False  # whether they also show what they were told

    def __init__(self, hass) -> None:
        self.hass, self.calls, self.broken, self.slow = hass, [], set(), {}
        for service in ("turn_on", "turn_off"):
            hass.services.async_register("light", service, self._call)
        for entity_id in (DESK, HALL):
            hass.states.async_set(entity_id, "off")

    async def _call(self, call) -> None:
        entity_id = call.data["entity_id"]
        self.calls.append((entity_id, call.service, {k: v for k, v in call.data.items() if k != "entity_id"}))
        if entity_id in self.slow:
            await self.slow[entity_id].wait()
        if entity_id in self.broken:
            raise HomeAssistantError("the lamp says no")
        if self.obey:
            self.hass.states.async_set(entity_id, call.service.removeprefix("turn_"))

    def take(self) -> list[Any]:
        """Return the calls since the last time, short: lamp, brightness."""
        calls, self.calls = self.calls, []
        return [(entity_id, data.get("brightness", 0)) for entity_id, _, data in calls]


@pytest.fixture(autouse=True)
async def zone(hass, enable_custom_integrations):
    await hass.config.async_set_time_zone("Europe/Berlin")


@pytest.fixture(autouse=True)
def calm(caplog):
    """No test may leave an exception in the log that nobody looks at."""
    yield
    records = [r for when in ("setup", "call") for r in caplog.get_records(when)]
    assert not [r.getMessage() for r in records if r.exc_info and r.levelname == "ERROR" and r.name != "aiohttp.access"]  # it stumbles over the clock of the tests


@pytest.fixture
def lamps(hass) -> Lamps:
    return Lamps(hass)


@pytest.fixture
def at(hass, freezer):
    """Let the clock on the wall jump to a time."""

    async def jump(text: str) -> None:
        now = datetime.fromisoformat(text).replace(tzinfo=ZONE)
        freezer.move_to(now)
        async_fire_time_changed(hass, now + timedelta(seconds=1))
        for _ in range(30):  # not async_block_till_done: it would wait for a lamp that is slow on purpose
            await asyncio.sleep(0)

    return jump


def stored(hass_storage, what: str = "plan") -> Any:
    return hass_storage.get(f"{DOMAIN}.{what}", {}).get("data")


def store(hass_storage, what: str, data: Any) -> None:
    """Put a file there from before the start of Home Assistant."""
    hass_storage[f"{DOMAIN}.{what}"] = {"version": 1, "minor_version": 1, "key": f"{DOMAIN}.{what}", "data": data}


async def begin(hass) -> MockConfigEntry:
    entry = MockConfigEntry(domain=DOMAIN, title="Vacation Light")
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    return entry


@pytest.fixture
async def entry(hass, lamps, at) -> MockConfigEntry:
    """The integration, running since noon of the first day."""
    await at("2026-07-01 12:00")
    entry = await begin(hass)
    await hass.async_block_till_done()
    return entry
