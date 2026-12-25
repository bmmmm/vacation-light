"""Shows whether a plan is running and whether the lamps follow it."""

from __future__ import annotations

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from .entity import VacationLightEntity


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry, async_add_entities: AddConfigEntryEntitiesCallback) -> None:
    """Add the sensors."""
    async_add_entities([ActiveSensor(entry, "active"), ProblemSensor(entry, "problem")])


class ActiveSensor(VacationLightEntity, BinarySensorEntity):
    """On from the start of the vacation until its last night is over."""

    _attr_device_class = BinarySensorDeviceClass.RUNNING

    @property
    def is_on(self) -> bool:
        """Return whether there is a plan."""
        return self._player.status is not None


class ProblemSensor(VacationLightEntity, BinarySensorEntity):
    """On while a lamp has been on or off against the plan for some minutes. Which one is in the log only."""

    _attr_device_class = BinarySensorDeviceClass.PROBLEM

    @property
    def is_on(self) -> bool:
        """Return whether a lamp does not follow."""
        return self._player.deviations.found
