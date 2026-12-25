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

    on: bool  # what it should be
    patience: CALLBACK_TYPE
    belief: CALLBACK_TYPE | None = None  # runs while the lamp is right again, but its integration only assumes so
    late: bool = False
    reported: bool = False


class Deviations:
    """The lamps that are wrong now, and whether one has been so for too long."""

    def __init__(self, hass: HomeAssistant, tell: Callable[[], Any]) -> None:
        """Start without any; tell is called when the answer of found changes."""
        self._hass, self._tell = hass, tell
        self._cases: dict[str, Case] = {}

    def __contains__(self, entity_id: str) -> bool:
        """Return whether a lamp is wrong, however short, and has shown nothing else since."""
        case = self._cases.get(entity_id)
        return case is not None and not case.belief

    @property
    def found(self) -> bool:
        """Return whether a lamp has been wrong for too long."""
        return any(case.reported for case in self._cases.values())

    @callback
    def async_judge(self, entity_id: str, state: State | None, *, on: bool, wrong: bool) -> None:
        """Take note of what a lamp shows. A state that is only assumed is believed if the lamp does not deny it in time."""
        case = self._cases.get(entity_id)
        if case and case.on is not on and not (wrong and case.reported):  # told something else: the time starts again
            self._async_settle(entity_id)
            case = None
        if wrong:
            if case is None:
                case = self._cases[entity_id] = Case(on, async_call_later(self._hass, PATIENCE, partial(self._async_late, entity_id)))
            case.on = on
            if case.belief:
                case.belief()
                case.belief = None
            self._async_report(entity_id)
        elif case and not (state and state.attributes.get(ATTR_ASSUMED_STATE)):
            self._async_settle(entity_id)
        elif case and not case.belief:
            case.belief = async_call_later(self._hass, PATIENCE, partial(self._async_settle, entity_id))

    @callback
    def async_clear(self) -> None:
        """Forget everything: another plan or none."""
        for case in self._cases.values():
            self._async_cancel(case)
        self._cases.clear()

    @callback
    def _async_cancel(self, case: Case) -> None:
        case.patience()
        if case.belief:
            case.belief()

    @callback
    def _async_settle(self, entity_id: str, _now: Any = None) -> None:
        case = self._cases.pop(entity_id)
        self._async_cancel(case)
        if case.reported:
            self._tell()

    @callback
    def _async_late(self, entity_id: str, _now: Any) -> None:
        self._cases[entity_id].late = True
        self._async_report(entity_id)

    @callback
    def _async_report(self, entity_id: str) -> None:
        case = self._cases[entity_id]
        if case.late and not case.belief and not case.reported:
            case.reported = True
            _LOGGER.warning("%s does not follow the plan", entity_id)
            self._tell()
