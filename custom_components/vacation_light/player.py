"""Play a finished plan. This module neither learns nor calculates anything.

The plan is stored because it has to survive a restart. A night is over an hour after its last
command and is deleted then, the rest when the vacation ends or somebody stops it. Next to it
stands which lamps are on because of a plan: they are owed an off command, whatever happens to
the plan. Times never go into a log, a state or an event.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from contextlib import suppress
from datetime import date, datetime, time, timedelta
from functools import partial
import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import ATTR_ENTITY_ID, STATE_OFF, STATE_ON, STATE_UNAVAILABLE, STATE_UNKNOWN
from homeassistant.core import CALLBACK_TYPE, Event, EventStateChangedData, HomeAssistant, State, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.event import async_track_point_in_time, async_track_state_change_event
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util

from .const import DOMAIN, SIGNAL_CHANGED
from .deviations import Deviations

_LOGGER = logging.getLogger(__name__)
TIMEOUT = 20  # seconds a lamp may take
RETRY = 60  # seconds until a failed command goes out again; a lamp behind a busy cloud needs the pause
LONGEST_PAUSE = 1800  # the pause grows with every failure, but the lamp is never given up
AFTERWARDS = 3600  # seconds from the last command of a night until it is over

# [seconds after midnight, index of the lamp, transition, brightness, color]. Brightness 0 is off.
# Color is a color temperature in kelvin, [hue, saturation] or None.
Command = list[Any]
OFF: Command = [0, 0, 0, 0, None]


class NotRunning(HomeAssistantError):
    """The integration is not set up or has been unloaded. The card translates it by its key."""

    def __init__(self) -> None:
        super().__init__(translation_domain=DOMAIN, translation_key="not_running")


def plan_store(hass: HomeAssistant) -> Store[dict[str, Any]]:
    """Return the store of the plan; the file is readable for Home Assistant only."""
    return Store(hass, 1, f"{DOMAIN}.plan", private=True, atomic_writes=True)


def lit_store(hass: HomeAssistant) -> Store[list[str]]:
    """Return the store of the lamps that are on because of a plan."""
    return Store(hass, 1, f"{DOMAIN}.lit", private=True, atomic_writes=True)


def due_at(night: dict[str, Any], command: Command) -> datetime:
    """Return when a command is due by the clock on the wall. In UTC, which has no hour twice."""
    clock = datetime.combine(date.fromisoformat(night["date"]), time()) + timedelta(seconds=command[0])
    return dt_util.as_utc(clock.replace(tzinfo=dt_util.get_default_time_zone()))


def over_at(nights: list[dict[str, Any]]) -> datetime:
    """Return when the first night is over: some time after its last command, at the latest when the next one begins."""
    end = due_at(nights[0], nights[0]["commands"][-1]) + timedelta(seconds=AFTERWARDS)
    return min([end, *(due_at(night, night["commands"][0]) for night in nights[1:2])])


def service_call(command: Command) -> tuple[str, dict[str, Any]]:
    """Translate a command. Home Assistant drops what a lamp does not support."""
    _, _, transition, brightness, color = command
    if not brightness:
        return "turn_off", {"transition": transition}
    data = {"transition": transition, "brightness": brightness}
    if isinstance(color, list):
        data["hs_color"] = color
    elif color:
        data["color_temp_kelvin"] = color
    return "turn_on", data


def _reachable(state: State | None) -> bool:
    return state is not None and state.state != STATE_UNAVAILABLE


class Player:
    """Send the commands of the stored plan when they are due."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        """Start without a plan."""
        self.hass = hass
        self.plan: dict[str, Any] | None = None
        self.deviations = Deviations(hass, partial(async_dispatcher_send, hass, SIGNAL_CHANGED))
        self._entry = entry
        self._plan_store, self._lit_store = plan_store(hass), lit_store(hass)
        self._lock, self._disk = asyncio.Lock(), asyncio.Lock()
        self._running = self._closed = False
        self._next = 0  # index of the next command of the first night
        self._timer: CALLBACK_TYPE | None = None
        self._watch: CALLBACK_TYPE | None = None
        self._want: dict[str, Command] = {}  # what each lamp should show now
        self._missed: set[str] = set()  # lamps that have not got that yet
        self._lit: set[str] = set()  # lamps that may be on because of a plan
        self._tasks: dict[str, asyncio.Task[None]] = {}  # one for each lamp that is being served
        self._wake: dict[str, asyncio.Event] = {}  # ends the pause of such a task
        self._reported: set[str] = set()

    @property
    def status(self) -> dict[str, Any] | None:
        """Return what people may see: how many nights are left and which."""
        if not self.plan:
            return None
        nights = self.plan["nights"]
        return {"nights": len(nights), "first": nights[0]["date"], "last": nights[-1]["date"]}

    async def async_load(self) -> None:
        """Read what is stored. Nothing is sent before async_run."""
        await self.async_load_lit()
        plan = await self._plan_store.async_load()
        self.plan = plan if plan and plan["nights"] else None

    async def async_load_lit(self) -> None:
        """Read which lamps are owed an off command."""
        self._lit = set(await self._lit_store.async_load() or [])

    @callback
    def async_run(self) -> None:
        """Home Assistant has started and knows its lamps: play on."""
        if not self._closed:
            self._running = True
            self._async_play(self.plan)

    async def async_start(self, plan: dict[str, Any]) -> None:
        """Replace the current plan."""
        await self._async_switch(plan)

    async def async_stop(self) -> None:
        """Turn off the lamps that the plan has on, and forget the plan."""
        await self._async_switch(None)

    async def _async_switch(self, plan: dict[str, Any] | None) -> None:
        async with self._lock:
            if self._closed:
                raise NotRunning
            self._async_play(plan)
            await self._async_write_plan()

    async def async_unload(self, *, dark: bool) -> None:
        """Stop the clock but keep the plan. If it does not go on soon, turn the lamps off."""
        async with self._lock:
            self._running, self._closed = False, True
            self._async_halt()
            tasks = list(self._tasks.values())
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if dark:
                await self.async_darken()

    async def async_darken(self) -> None:
        """Turn off once what a plan has on. A lamp that does not answer stays in the list."""
        lit = [entity_id for entity_id in self._lit if _reachable(self.hass.states.get(entity_id))]
        done = await asyncio.gather(*(self._async_call(entity_id, OFF) for entity_id in lit))
        self._lit -= {entity_id for entity_id, off in zip(lit, done, strict=True) if off}
        await self._async_write_lit()

    async def _async_write_plan(self) -> None:
        await self._async_write(self._plan_store, lambda: self.plan)

    async def _async_write_lit(self) -> None:
        await self._async_write(self._lit_store, lambda: sorted(self._lit))

    async def _async_write(self, store: Store[Any], current: Callable[[], Any]) -> None:
        """Bring the disk up to date. One after the other, so that nothing deleted comes back."""
        async with self._disk:
            if data := current():
                await store.async_save(data)
            else:
                await store.async_remove()

    @callback
    def _async_halt(self) -> None:
        for cancel in (self._timer, self._watch):
            if cancel:
                cancel()
        self._timer = self._watch = None
        self.deviations.async_clear()

    @callback
    def _async_play(self, plan: dict[str, Any] | None) -> None:
        """Go on with this plan or with none. What is on goes out unless the plan has it on now."""
        self._async_halt()
        self.plan, self._next = plan, 0
        self._want, self._missed = {}, set()
        self._reported.clear()
        if self._running:
            self._watch = async_track_state_change_event(self.hass, {*self._lit, *(plan["lamps"] if plan else ())}, self._async_changed)
            self._async_send(dict.fromkeys(self._lit, OFF))
            if plan:
                self._async_advance()
        async_dispatcher_send(self.hass, SIGNAL_CHANGED)

    @callback
    def _async_advance(self, _now: datetime | None = None) -> None:
        """Send what is due and sleep until the next command. Of several only the last counts."""
        self._timer = None
        now, plan, due = dt_util.utcnow(), self.plan, {}
        lamps, nights = plan["lamps"], plan["nights"]
        left, begins = len(nights), "begun" not in plan
        while nights and not self._timer:
            commands = nights[0]["commands"]
            while self._next < len(commands) and due_at(nights[0], commands[self._next]) <= now:
                due[lamps[commands[self._next][1]]] = commands[self._next]
                self._next += 1
                plan["begun"] = True
            when = due_at(nights[0], commands[self._next]) if self._next < len(commands) else over_at(nights)
            if when > now:
                self._timer = async_track_point_in_time(self.hass, self._async_advance, when)
            else:
                nights.pop(0)
                self._next = 0
        self.plan = plan if nights else None  # first of all: once it is over, the lamps belong to the people
        if len(nights) < left:  # every night ends dark: once, a lamp goes off that came on by itself, for example by a timer in its own app
            for entity_id in lamps:
                if entity_id in self._want and entity_id not in due and self.hass.states.is_state(entity_id, STATE_ON):
                    due[entity_id] = OFF
                    self._async_note(entity_id, lit=True)  # it is owed that even if this was the last night
        if "begun" in plan:  # from the first command on, lamps the plan does not name are meant to be off
            for entity_id in lamps:
                if (begins or entity_id not in self._want) and entity_id not in due:
                    self._want[entity_id] = OFF
                    if self.hass.states.is_state(entity_id, STATE_ON):
                        due[entity_id] = OFF
        self._async_send(due)
        if len(nights) < left:  # a night is over: delete it from the disk as well
            self._entry.async_create_task(self.hass, self._async_write_plan())
            async_dispatcher_send(self.hass, SIGNAL_CHANGED)

    @callback
    def _async_send(self, commands: dict[str, Command]) -> None:
        """Change what lamps should show. An off command does not wait until a pause is over."""
        for entity_id, command in commands.items():
            self._want[entity_id] = command
            self._missed.add(entity_id)
            self._async_judge(entity_id)
            if entity_id not in self._tasks:
                self._wake[entity_id] = asyncio.Event()
                self._tasks[entity_id] = self._entry.async_create_background_task(self.hass, self._async_serve(entity_id), f"{DOMAIN} {entity_id}", eager_start=False)
            elif not command[3]:
                self._wake[entity_id].set()

    def _owed(self, entity_id: str) -> bool:
        """Return whether a lamp still waits for its command. After the vacation only what the plan turned on does."""
        return entity_id in self._missed and (self.plan is not None or entity_id in self._lit)

    async def _async_serve(self, entity_id: str) -> None:
        """Bring one lamp to what it should show, one command at a time: a slow lamp skips instead of lagging."""
        wake, tried, failed = self._wake[entity_id], None, 0
        try:
            while self._owed(entity_id) and _reachable(self.hass.states.get(entity_id)):  # else _async_changed goes on
                wake.clear()
                command = self._want[entity_id]
                if command[3]:
                    self._async_note(entity_id, lit=True)
                if await self._async_call(entity_id, command):
                    if not command[3]:
                        self._async_note(entity_id, lit=False)
                    if self._want.get(entity_id) is command:
                        self._missed.discard(entity_id)
                    continue
                tried, failed = command, failed + 1 if tried is command else 1
                with suppress(TimeoutError):
                    async with asyncio.timeout(min(RETRY * failed, LONGEST_PAUSE)):
                        await wake.wait()
        finally:
            del self._tasks[entity_id], self._wake[entity_id]

    @callback
    def _async_note(self, entity_id: str, *, lit: bool) -> None:
        """Remember which lamps are on because of the plan, also across a restart."""
        if lit != (entity_id in self._lit):
            (self._lit.add if lit else self._lit.discard)(entity_id)
            self._async_judge(entity_id)
            self._entry.async_create_task(self.hass, self._async_write_lit())

    @callback
    def _async_judge(self, entity_id: str) -> None:
        """Compare a lamp with the plan. Only on and off count: many lamps report brightness and color a little off."""
        command, state = self._want.get(entity_id), self.hass.states.get(entity_id)
        if command is None:
            return
        if command[3]:
            wrong = state is None or state.state != STATE_ON
        elif state is None or state.state == STATE_OFF:
            wrong = False
        elif entity_id in self._lit:  # it has not got its off command, and nobody knows whether it is still on
            wrong = True
        else:  # before and after the vacation the lamps belong to the people: only one that has not gone off yet counts
            wrong = state.state == STATE_ON and ("begun" in (self.plan or ()) or entity_id in self.deviations)
        self.deviations.async_judge(entity_id, state, on=bool(command[3]), wrong=wrong)

    async def _async_call(self, entity_id: str, command: Command) -> bool:
        """Send one command and return whether the lamp took it."""
        service, data = service_call(command)
        try:
            async with asyncio.timeout(TIMEOUT):
                await self.hass.services.async_call("light", service, {ATTR_ENTITY_ID: entity_id, **data}, blocking=True)
        except Exception as err:  # noqa: BLE001 - whatever an integration raises, the other lamps go on
            if entity_id not in self._reported:
                self._reported.add(entity_id)
                _LOGGER.warning("%s did not take a command (%s)", entity_id, type(err).__name__)
            return False
        return True

    @callback
    def _async_changed(self, event: Event[EventStateChangedData]) -> None:
        """A lamp is back: catch up. During the vacation it also goes out if it came on by itself."""
        entity_id, old, new = event.data["entity_id"], event.data["old_state"], event.data["new_state"]
        self._async_judge(entity_id)
        if not _reachable(new) or (_reachable(old) and old.state != STATE_UNKNOWN) or entity_id not in self._want:
            return
        command = self._want[entity_id]
        if self._owed(entity_id) or (self.plan and not command[3] and new.state == STATE_ON):
            self._async_send({entity_id: command})
            if entity_id in self._wake:
                self._wake[entity_id].set()
