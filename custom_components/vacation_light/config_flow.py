"""Set up Vacation Light. Rooms and lamps are chosen in the card."""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult

from .const import DOMAIN


class VacationLightConfigFlow(ConfigFlow, domain=DOMAIN):
    """One entry, nothing to fill in."""

    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        """Ask once, then create the entry."""
        if user_input is None:
            return self.async_show_form(step_id="user")
        return self.async_create_entry(title="Vacation Light", data={})
