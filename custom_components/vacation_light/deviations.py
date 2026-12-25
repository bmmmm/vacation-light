"""Notice lamps that are on or off against the plan. This module switches nothing and never says when."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
import logging
from typing import Any

from homeassistant.const import ATTR_ASSUMED_STATE
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, State, callback
from homeassistant.helpers.event import async_call_later

_LOGGER = logging.getLogger(__name__)
PATIENCE = 300  # seconds a lamp may be wrong; a restart or a repeated command takes less


@dataclass
class Case:
    """One lamp that is wrong."""

    cancel: CALLBACK_TYPE
    seen: bool = False  # the lamp itself has said so: a state that is only assumed does not settle that
    reported: bool = False


class Deviations:
    """The lamps that are wrong now, and whether one has been so for too long."""

    def __init__(self, hass: HomeAssistant, tell: Callable[[], Any]) -> None:
        """Start without any; tell is called when the answer of found changes."""
        self._hass, self._tell = hass, tell
        self._cases: dict[str, Case] = {}

    def __contains__(self, entity_id: str) -> bool:
        """Return whether a lamp is wrong, however short."""
        return entity_id in self._cases

    @property
    def found(self) -> bool:
        """Return whether a lamp has been wrong for too long."""
        return any(case.reported for case in self._cases.values())

    @callback
    def async_judge(self, entity_id: str, state: State | None, *, wrong: bool) -> None:
        """Take note of what a lamp shows now."""
        case = self._cases.get(entity_id)
        assumed = state is not None and bool(state.attributes.get(ATTR_ASSUMED_STATE))
        if wrong:
            if case is None:
                case = self._cases[entity_id] = Case(async_call_later(self._hass, PATIENCE, partial(self._async_report, entity_id)))
            case.seen = case.seen or not assumed
        elif case and not (assumed and case.seen):
            case.cancel()
            del self._cases[entity_id]
            if case.reported:
                self._tell()

    @callback
    def async_clear(self) -> None:
        """Forget everything: another plan or none."""
        for case in self._cases.values():
            case.cancel()
        self._cases.clear()

    @callback
    def _async_report(self, entity_id: str, _now: Any) -> None:
        self._cases[entity_id].reported = True
        _LOGGER.warning("%s does not follow the plan", entity_id)
        self._tell()
