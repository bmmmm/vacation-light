"""What the card may ask for."""

from __future__ import annotations

from contextlib import suppress
from datetime import date
from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_connect, async_dispatcher_send
from homeassistant.util import dt as dt_util

from .const import DOMAIN, MAX_NIGHTS, SIGNAL_CHANGED
from .player import due_at

LONGEST = 2 * 86400  # seconds after midnight; evenings run into the next day


def _number(value: Any, low: float, high: float) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and low <= value <= high


def _color(value: Any) -> bool:
    if isinstance(value, list):
        return len(value) == 2 and _number(value[0], 0, 360) and _number(value[1], 0, 100)
    return value is None or _number(value, 1000, 20000)


def valid_plan(plan: dict[str, Any]) -> dict[str, Any]:
    """Refuse everything the player could stumble over, and plans that leave a lamp on."""
    lamps, free = plan["lamps"], 0  # free: when the night before is over, in seconds since the year 1
    if len(set(lamps)) != len(lamps):
        raise vol.Invalid("a lamp is listed twice")
    for night in plan["nights"]:
        midnight, clock, lit = date.fromisoformat(night["date"]).toordinal() * 86400, 0, set()
        for command in night["commands"]:
            if not isinstance(command, list) or len(command) != 5:
                raise vol.Invalid("a command needs five values")
            at, lamp, transition, brightness, color = command
            if not (_number(at, clock, LONGEST) and _number(lamp, 0, len(lamps) - 1) and isinstance(lamp, int)):
                raise vol.Invalid("commands are not in order or name an unknown lamp")
            if not (_number(transition, 0, 3600) and _number(brightness, 0, 255) and isinstance(brightness, int) and _color(color)):
                raise vol.Invalid("a command has an impossible value")
            clock = at
            (lit.add if brightness else lit.discard)(lamp)
        if lit:
            raise vol.Invalid("a lamp would stay on")
        if midnight + night["commands"][0][0] < free:
            raise vol.Invalid("nights overlap or are not in order")
        free = midnight + clock
    return plan


def _date(value: Any) -> str:
    try:
        day = date.fromisoformat(value)
    except (TypeError, ValueError) as err:
        raise vol.Invalid("not a date") from err
    if not 2000 <= day.year < 3000:  # the calendar has two ends, and a night must not reach beyond either
        raise vol.Invalid("not a date anybody means")
    return day.isoformat()


PLAN = vol.Schema(
    vol.All(
        {
            vol.Required("lamps"): [vol.All(str, cv.entity_domain("light"))],
            vol.Required("nights"): vol.All(
                [{vol.Required("date"): _date, vol.Required("commands"): vol.All(list, vol.Length(min=1))}],
                vol.Length(min=1, max=MAX_NIGHTS),
            ),
        },
        valid_plan,
    )
)
# Only what is known: whatever else a home may hold in the browser, real evenings above all, stays there.
SETUP = vol.Schema(
    {
        vol.Required("home"): dict.fromkeys(("floor", "hub", "rooms", "lamps", "routine", "detours"), object),
        vol.Required("params"): dict.fromkeys(("seed", "start", "bed", "min_gap", "motion", "dim", "wave"), object),
    }
)


def _checked(connection: websocket_api.ActiveConnection, msg: dict[str, Any], key: str, schema: vol.Schema) -> Any:
    """Return the checked value or None. Errors of the message schema would write the content into the log."""
    try:
        return schema(msg[key])
    except vol.Invalid:
        connection.send_error(msg["id"], websocket_api.ERR_INVALID_FORMAT, f"This {key} is not valid")
        return None


def _runtime(hass: HomeAssistant) -> Any:
    for entry in hass.config_entries.async_entries(DOMAIN):
        if runtime := getattr(entry, "runtime_data", None):
            return runtime
    raise HomeAssistantError("Vacation Light is not running")


@callback
def async_register(hass: HomeAssistant) -> None:
    """Register the commands."""
    for command in (async_subscribe, async_save, async_start, async_stop):
        websocket_api.async_register_command(hass, command)


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/subscribe"})
@callback
def async_subscribe(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """Send rooms, settings and the status now and after every change. Never the plan.

    Rooms and settings are for administrators only: together they are enough to calculate the plan.
    """

    @callback
    def tell() -> None:
        if not hass.config_entries.async_entries(DOMAIN):  # removed
            connection.send_event(msg["id"], None)
            return
        with suppress(HomeAssistantError):  # reloading; it tells again when it is back
            runtime = _runtime(hass)
            connection.send_event(msg["id"], {"setup": runtime.setup if connection.user.is_admin else None, "status": runtime.player.status})

    try:
        _runtime(hass)
    except HomeAssistantError as err:  # the card asks again and again, that is nothing for the log
        connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, str(err))
        return
    connection.subscriptions[msg["id"]] = async_dispatcher_connect(hass, SIGNAL_CHANGED, tell)
    connection.send_result(msg["id"])
    tell()


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/save", vol.Required("setup"): object, vol.Required("revision"): str, vol.Required("before"): list})
@websocket_api.require_admin
@websocket_api.async_response
async def async_save(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """Keep rooms, lamps and settings, unless somebody else has saved since the card has looked."""
    if (setup := _checked(connection, msg, "setup", SETUP)) is None:
        return
    runtime = _runtime(hass)
    if (runtime.setup or {}).get("revision") not in msg["before"]:
        connection.send_error(msg["id"], "outdated", "Somebody else has saved in the meantime")
        return
    runtime.setup = setup = {**setup, "revision": msg["revision"]}
    await runtime.store.async_save(setup)
    connection.send_result(msg["id"])
    async_dispatcher_send(hass, SIGNAL_CHANGED)


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/start", vol.Required("plan"): object})
@websocket_api.require_admin
@websocket_api.async_response
async def async_start(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """Take over a plan and play it."""
    if (plan := _checked(connection, msg, "plan", PLAN)) is None:
        return
    last = plan["nights"][-1]
    if due_at(last, last["commands"][-1]) <= dt_util.utcnow():
        connection.send_error(msg["id"], "evening_over", "The last evening is already over")
        return
    await _runtime(hass).player.async_start(plan)
    connection.send_result(msg["id"])


@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/stop"})
@websocket_api.async_response
async def async_stop(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]) -> None:
    """Stop and delete the plan. Everybody who may use the lamps may do that."""
    await _runtime(hass).player.async_stop()
    connection.send_result(msg["id"])
