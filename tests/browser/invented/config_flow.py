"""One step, nothing to ask: the test adds the lamps by script."""

from homeassistant.config_entries import ConfigFlow

from . import DOMAIN


class InventedFlow(ConfigFlow, domain=DOMAIN):
    VERSION = 1

    async def async_step_user(self, user_input=None):
        return self.async_create_entry(title="Invented lamps", data={})
