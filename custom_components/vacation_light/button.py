"""Ends the vacation, for example from an automation when somebody comes home."""

from __future__ import annotations

from homeassistant.components.button import ButtonEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .entity import VacationLightEntity


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback) -> None:
    """Add the button."""
    async_add_entities([StopButton(entry, "stop")])


class StopButton(VacationLightEntity, ButtonEntity):
    """Turns off what the plan has on and deletes the plan."""

    async def async_press(self) -> None:
        """Stop."""
        await self._player.async_stop()
