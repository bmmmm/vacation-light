"""What both entities have in common."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity import Entity

from .const import DOMAIN, SIGNAL_CHANGED


class VacationLightEntity(Entity):
    """An entity that follows the player. The states never say when something happens."""

    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, entry: ConfigEntry, key: str) -> None:
        """Name the entity after its key."""
        self._player = entry.runtime_data.player
        self._attr_translation_key = key
        self._attr_unique_id = f"{entry.entry_id}_{key}"
        self._attr_device_info = DeviceInfo(entry_type=DeviceEntryType.SERVICE, identifiers={(DOMAIN, entry.entry_id)}, name="Vacation Light")

    async def async_added_to_hass(self) -> None:
        """Update whenever the player says so."""
        self.async_on_remove(async_dispatcher_connect(self.hass, SIGNAL_CHANGED, self.async_write_ha_state))
