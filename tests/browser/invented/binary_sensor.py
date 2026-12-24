"""Motion sensors that never see anybody."""

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.helpers.device_registry import DeviceInfo

from . import DOMAIN


async def async_setup_entry(hass, entry, add):
    add(Motion(d) for d in hass.data[DOMAIN][0] if d["kind"] == "motion")


class Motion(BinarySensorEntity):
    _attr_should_poll = False
    _attr_device_class = BinarySensorDeviceClass.MOTION
    _attr_is_on = False

    def __init__(self, device):
        self.entity_id = f"binary_sensor.{device['id']}"
        self._attr_unique_id = device["id"]
        self._attr_name = device["name"]
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN, device["id"])}, name=device["name"])
