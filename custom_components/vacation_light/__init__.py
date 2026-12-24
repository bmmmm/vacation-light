"""Vacation Light: lamps that behave as if somebody were at home."""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
from pathlib import Path
from typing import Any

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.start import async_at_started
from homeassistant.helpers.storage import STORAGE_DIR, Store
from homeassistant.helpers.typing import ConfigType

from . import websocket
from .const import DOMAIN, SIGNAL_CHANGED
from .player import Player, lit_store, plan_store

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)
PLATFORMS = [Platform.BINARY_SENSOR, Platform.BUTTON]
WWW = Path(__file__).parent / "www"


@dataclass
class Runtime:
    """What belongs to the running entry."""

    player: Player
    store: Store[dict[str, Any]]
    setup: dict[str, Any] | None  # rooms, lamps and settings, as the card saved them, and their revision


type VacationLightEntry = ConfigEntry[Runtime]


def setup_store(hass: HomeAssistant) -> Store[dict[str, Any]]:
    """Return the store of rooms, lamps and settings."""
    return Store(hass, 1, f"{DOMAIN}.setup", private=True, atomic_writes=True)


def _version() -> str:
    """Return a new address for every change, because browsers keep the files."""
    return hashlib.sha256(b"".join(path.read_bytes() for path in sorted(WWW.glob("*.js")))).hexdigest()[:12]


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Serve the card. The files hold program code only: they can be read without a login."""
    url = f"/{DOMAIN}/{await hass.async_add_executor_job(_version)}"
    await hass.http.async_register_static_paths([StaticPathConfig(url, str(WWW), True)])
    add_extra_js_url(hass, f"{url}/card.js")
    websocket.async_register(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: VacationLightEntry) -> bool:
    """Load the setup and continue a plan once all lamps are there."""
    store, player = setup_store(hass), Player(hass, entry)
    await player.async_load()
    entry.runtime_data = Runtime(player, store, await store.async_load())
    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)

    @callback
    def run(_hass: HomeAssistant) -> None:
        player.async_run()

    entry.async_on_unload(async_at_started(hass, run))
    return True


async def async_unload_entry(hass: HomeAssistant, entry: VacationLightEntry) -> bool:
    """Unload; a stored plan stays and continues later. A disabled entry may stay so for long: lamps off."""
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    await entry.runtime_data.player.async_unload(dark=entry.disabled_by is not None)
    return True


async def async_remove_entry(hass: HomeAssistant, entry: VacationLightEntry) -> None:
    """Leave nothing behind: no lamp that is on because of the plan, and no file."""

    def remove_broken() -> None:  # Home Assistant puts files aside that it cannot read
        for path in Path(hass.config.path(STORAGE_DIR)).glob(f"{DOMAIN}.*.corrupt.*"):
            path.unlink(missing_ok=True)

    player = Player(hass, entry)
    try:
        await player.async_load_lit()
        await player.async_darken()
    finally:
        for store in (plan_store, lit_store, setup_store):
            await store(hass).async_remove()
        await hass.async_add_executor_job(remove_broken)
        async_dispatcher_send(hass, SIGNAL_CHANGED)  # an open page must not go on showing a vacation
