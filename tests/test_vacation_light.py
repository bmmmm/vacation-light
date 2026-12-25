"""The player and what the card may ask for. All homes, lamps and evenings here are invented."""

from __future__ import annotations

import asyncio
from datetime import datetime
import json
from pathlib import Path

from conftest import DESK, HALL, SETUP, ZONE, H, begin, evening, night, plan, store, stored, two
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry
import voluptuous as vol

import custom_components.vacation_light as integration
from custom_components.vacation_light import player as player_module
from custom_components.vacation_light.const import DOMAIN
from custom_components.vacation_light.player import due_at
from custom_components.vacation_light.websocket import PLAN
from homeassistant.config_entries import ConfigEntryDisabler
from homeassistant.const import EVENT_HOMEASSISTANT_STARTED
from homeassistant.core import CoreState
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.storage import Store
from homeassistant.setup import async_setup_component


async def test_plays_by_the_clock(hass, entry, lamps, at) -> None:
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 17:59")
    assert lamps.calls == []
    await at("2026-07-01 18:00")
    assert lamps.calls == [(DESK, "turn_on", {"transition": 4, "brightness": 200, "hs_color": [20.5, 60.0]})]
    lamps.calls.clear()
    await at("2026-07-01 19:00")
    assert lamps.calls == [(HALL, "turn_on", {"transition": 0, "brightness": 100, "color_temp_kelvin": 2700})]
    lamps.calls.clear()
    await at("2026-07-01 19:05")
    assert lamps.calls == [(HALL, "turn_off", {"transition": 0})]
    lamps.calls.clear()
    await at("2026-07-01 20:00")
    await at("2026-07-01 23:00")
    await at("2026-07-02 18:00")
    assert lamps.take() == [(DESK, 50), (DESK, 0), (DESK, 200)]


async def test_every_played_night_is_deleted(hass, hass_storage, entry, lamps, at) -> None:
    player = entry.runtime_data.player
    await player.async_start(two())
    assert [n["date"] for n in stored(hass_storage)["nights"]] == ["2026-07-01", "2026-07-02"]
    assert player.status == {"nights": 2, "first": "2026-07-01", "last": "2026-07-02"}
    assert hass.states.get("binary_sensor.vacation_light_vacation").state == "on"
    await at("2026-07-01 22:59")
    assert player.status["nights"] == 2
    await at("2026-07-01 23:00")
    await at("2026-07-01 23:59")
    assert player.status["nights"] == 2
    await at("2026-07-02 00:00")
    await at("2026-07-02 00:01")
    assert [n["date"] for n in stored(hass_storage)["nights"]] == ["2026-07-02"]
    assert player.status == {"nights": 1, "first": "2026-07-02", "last": "2026-07-02"}
    await at("2026-07-02 22:00")
    await at("2026-07-02 23:00")
    assert hass.states.get("binary_sensor.vacation_light_vacation").state == "on"
    await at("2026-07-03 00:00")
    assert stored(hass_storage) is None
    assert player.status is None
    assert hass.states.get("binary_sensor.vacation_light_vacation").state == "off"


async def test_a_restart_catches_up(hass, hass_storage, lamps, at) -> None:
    store(hass_storage, "plan", plan(*map(evening, ("2026-06-30", "2026-07-01", "2026-07-02"))))
    await at("2026-07-01 20:30")
    await begin(hass)
    await at("2026-07-01 20:31")
    assert sorted(lamps.take()) == [(DESK, 50), (HALL, 0)]  # only the last command of each lamp
    assert [n["date"] for n in stored(hass_storage)["nights"]] == ["2026-07-01", "2026-07-02"]
    await at("2026-07-01 23:00")
    assert lamps.take() == [(DESK, 0)]


async def started(hass) -> None:
    """All integrations are up now, and with them the lamps."""
    hass.set_state(CoreState.running)
    hass.bus.async_fire(EVENT_HOMEASSISTANT_STARTED)


async def test_waits_until_home_assistant_has_started(hass, hass_storage, lamps, at) -> None:
    store(hass_storage, "plan", two())
    await at("2026-07-01 18:30")
    hass.set_state(CoreState.starting)
    entry = await begin(hass)
    await at("2026-07-01 18:31")
    assert lamps.take() == []
    await entry.runtime_data.player.async_start(two())  # a new plan has to wait as well
    await at("2026-07-01 18:32")
    assert lamps.take() == []
    await started(hass)
    await at("2026-07-01 18:33")
    assert lamps.take() == [(DESK, 200)]


async def test_a_stop_before_home_assistant_has_started(hass, hass_storage, lamps, at) -> None:
    store(hass_storage, "plan", two())
    store(hass_storage, "lit", [DESK])
    await at("2026-07-01 18:30")
    hass.set_state(CoreState.starting)
    entry = await begin(hass)
    await entry.runtime_data.player.async_stop()
    assert stored(hass_storage) is None
    await at("2026-07-01 18:31")
    assert lamps.take() == []
    await started(hass)
    await at("2026-07-01 18:32")
    await at("2026-07-01 20:00")
    assert lamps.take() == [(DESK, 0)]
    assert stored(hass_storage, "lit") is None


async def test_stop_turns_off_what_the_plan_has_on(hass, hass_storage, entry, lamps, at) -> None:
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await at("2026-07-01 19:00")
    await at("2026-07-01 19:05")  # the hall is off again: somebody may have it on by hand now
    lamps.take()
    await hass.services.async_call("button", "press", {"entity_id": "button.vacation_light_end_vacation"}, blocking=True)
    await at("2026-07-01 19:06")
    assert lamps.take() == [(DESK, 0)]
    assert stored(hass_storage) is None
    assert entry.runtime_data.player.status is None
    await at("2026-07-01 20:00")
    await at("2026-07-02 18:00")
    assert lamps.take() == []


async def test_a_new_plan_replaces_the_old_one(hass, hass_storage, entry, lamps, at) -> None:
    player = entry.runtime_data.player
    await player.async_start(two())
    await at("2026-07-01 18:00")
    lamps.take()
    await player.async_start(plan(night("2026-07-01", [21 * H, 1, 0, 10, None], [22 * H, 1, 0, 0, None])))
    await at("2026-07-01 20:00")
    assert lamps.take() == [(DESK, 0)]
    await at("2026-07-01 21:00")
    assert lamps.take() == [(HALL, 10)]
    assert len(stored(hass_storage)["nights"]) == 1


async def test_a_failed_command_is_repeated(hass, entry, lamps, at, caplog) -> None:
    lamps.broken.add(DESK)
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    assert lamps.take() == [(DESK, 200)]
    await at("2026-07-01 18:00:30")
    assert lamps.take() == []
    await at("2026-07-01 18:01:01")
    assert lamps.take() == [(DESK, 200)]
    await at("2026-07-01 19:00")  # the other lamp does not wait
    assert (HALL, 100) in lamps.take()
    assert caplog.text.count("did not take a command") == 1
    message = next(r.getMessage() for r in caplog.records if "did not take" in r.getMessage())
    assert message == f"{DESK} did not take a command (HomeAssistantError)"  # nothing about when or what


async def test_the_next_command_waits_for_the_pause(hass, entry, lamps, at) -> None:
    """A lamp that says no is asked once a minute, however many commands there are. Only an off command does not wait."""
    lamps.broken.add(DESK)
    await entry.runtime_data.player.async_start(plan(night("2026-07-01", [18 * H, 0, 0, 100, None], [18 * H + 20, 0, 0, 90, None], [18 * H + 40, 0, 0, 0, None])))
    await at("2026-07-01 18:00:00")
    await at("2026-07-01 18:00:20")
    assert lamps.take() == [(DESK, 100)]
    await at("2026-07-01 18:00:40")
    assert lamps.take() == [(DESK, 0)]


async def test_a_lamp_is_never_given_up(hass, entry, lamps, at, monkeypatch) -> None:
    """The pauses grow up to a limit; the off command counts on its own and does not wait for them."""
    monkeypatch.setattr(player_module, "LONGEST_PAUSE", 180)
    await entry.runtime_data.player.async_start(plan(night("2026-07-01", [18 * H, 0, 0, 100, None], [19 * H, 0, 0, 0, None])))
    lamps.broken.add(DESK)

    async def tries(hour: int) -> list[float]:
        """Return in which minutes the lamp was asked."""
        found = []
        for step in range(40):
            await at(f"2026-07-01 {hour}:{step // 2:02}:{step % 2 * 30:02}")
            found += [step / 2 for _ in lamps.take()]
        return found

    assert await tries(18) == [0, 1, 3, 6, 9, 12, 15, 18]
    await at("2026-07-01 18:59:50")  # the next pause has just begun
    lamps.take()
    assert await tries(19) == [0, 1, 3, 6, 9, 12, 15, 18]
    lamps.broken.clear()
    await at("2026-07-01 19:21")
    await at("2026-07-01 22:00")
    assert lamps.take() == [(DESK, 0)]


async def test_a_command_during_a_call_that_fails(hass, entry, lamps, at) -> None:
    """An off command that comes in while the lamp is busy goes out right after that, without a pause."""
    door = lamps.slow[DESK] = asyncio.Event()
    lamps.broken.add(DESK)
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await entry.runtime_data.player.async_stop()
    await at("2026-07-01 18:00:01")
    assert lamps.take() == [(DESK, 200)]
    door.set()
    await at("2026-07-01 18:00:02")
    assert lamps.take() == [(DESK, 0)]


async def test_a_slow_lamp_skips(hass, entry, lamps, at) -> None:
    door = lamps.slow[DESK] = asyncio.Event()
    commands = [[18 * H + i, 0, 0, 100 + i, None] for i in range(5)]
    await entry.runtime_data.player.async_start(plan(night("2026-07-01", *commands, [23 * H, 0, 0, 0, None])))
    for i in range(5):
        await at(f"2026-07-01 18:00:0{i}")
    assert lamps.take() == [(DESK, 100)]  # still busy with the first one
    door.set()
    await at("2026-07-01 18:00:09")
    assert lamps.take() == [(DESK, 104)]


async def test_a_lamp_that_never_answers_is_asked_again(hass, entry, lamps, at) -> None:
    lamps.slow[DESK] = asyncio.Event()
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await at("2026-07-01 18:00:19")
    await at("2026-07-01 18:01:10")  # given up after TIMEOUT
    assert lamps.take() == [(DESK, 200)]
    await at("2026-07-01 18:02:11")  # and asked again after RETRY
    assert lamps.take() == [(DESK, 200)]


async def test_an_unavailable_lamp_catches_up(hass, entry, lamps, at) -> None:
    hass.states.async_set(DESK, "unavailable")
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await at("2026-07-01 20:00")
    assert (DESK, 200) not in lamps.calls and lamps.take() == [(HALL, 0)]
    hass.states.async_set(DESK, "off")
    await at("2026-07-01 20:01")
    assert lamps.take() == [(DESK, 50)]
    hass.states.async_set(DESK, "unavailable")  # gone and back without missing anything
    hass.states.async_set(DESK, "off")
    hass.states.async_set(HALL, "on")  # somebody uses the switch
    await at("2026-07-01 20:02")
    assert lamps.take() == []


async def test_a_lamp_that_was_never_there_belongs_to_the_people_afterwards(hass, hass_storage, entry, lamps, at) -> None:
    """Without power for the whole vacation. The switch at the wall brings it back, and then it has to stay on."""
    hass.states.async_set(DESK, "unavailable")
    await entry.runtime_data.player.async_start(plan(evening("2026-07-01")))
    for time in ("07-01 18:00", "07-01 19:00", "07-01 19:05", "07-01 20:00", "07-01 23:00", "07-02 00:00"):
        await at(f"2026-{time}")
    assert lamps.take() == [(HALL, 100), (HALL, 0)]
    assert entry.runtime_data.player.status is None and stored(hass_storage, "lit") is None
    hass.states.async_set(DESK, "on")
    await at("2026-07-02 09:00")
    assert lamps.take() == []


async def test_after_the_vacation_a_lamp_that_was_dark_belongs_to_the_people(hass, entry, lamps, at) -> None:
    await entry.runtime_data.player.async_start(plan(evening("2026-07-01")))
    for time in ("07-01 18:00", "07-01 19:00", "07-01 19:05", "07-01 20:00", "07-01 23:00", "07-02 00:00"):
        await at(f"2026-{time}")
    lamps.take()
    hass.states.async_set(DESK, "unavailable")
    hass.states.async_set(DESK, "on")
    await at("2026-07-02 09:00")
    assert lamps.take() == []


async def test_a_start_after_the_vacation_touches_only_what_the_plan_turned_on(hass, hass_storage, lamps, at) -> None:
    store(hass_storage, "plan", two())
    store(hass_storage, "lit", [HALL])
    for entity_id in (DESK, HALL):
        hass.states.async_set(entity_id, "on")
    await at("2026-07-05 12:00")
    await begin(hass)
    await at("2026-07-05 12:01")
    assert lamps.take() == [(HALL, 0)]
    assert stored(hass_storage) is None and stored(hass_storage, "lit") is None


async def test_a_lamp_stays_as_it_should_be_while_others_change(hass, entry, lamps, at) -> None:
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    hass.states.async_set(DESK, "on")
    await at("2026-07-01 19:00")
    hass.states.async_set(HALL, "on")
    await at("2026-07-01 19:05")
    assert lamps.take() == [(DESK, 200), (HALL, 100), (HALL, 0)]


async def test_a_lamp_of_an_old_plan_that_was_never_on_is_left_alone(hass, entry, lamps, at) -> None:
    hass.states.async_set(DESK, "unavailable")
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await entry.runtime_data.player.async_start(plan(evening("2026-07-02")))
    hass.states.async_set(DESK, "off")
    await at("2026-07-01 18:01")
    assert lamps.take() == []
    await at("2026-07-02 18:00")
    assert lamps.take() == [(DESK, 200)]


async def test_a_lamp_that_is_deleted_while_it_is_missing(hass, entry, lamps, at) -> None:
    hass.states.async_set(DESK, "unavailable")
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    hass.states.async_remove(DESK)
    await at("2026-07-01 18:01")
    assert lamps.take() == []
    hass.states.async_set(DESK, "off")
    await at("2026-07-01 18:02")
    assert lamps.take() == [(DESK, 200)]
    hass.states.async_set(HALL, "unavailable")  # this one has what it needs
    hass.states.async_remove(HALL)
    await at("2026-07-01 18:03")
    assert lamps.take() == []


async def test_a_lamp_that_comes_back_dark_is_not_asked(hass, entry, lamps, at) -> None:
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await at("2026-07-01 23:00")
    lamps.take()
    hass.states.async_set(DESK, "unavailable")
    hass.states.async_set(DESK, "off")
    await at("2026-07-02 03:00")
    assert lamps.take() == []


async def test_the_list_of_lamps_is_written_only_when_it_changes(hass, entry, lamps, at, monkeypatch) -> None:
    written = []
    save = Store.async_save

    async def count(self, data) -> None:
        written.append((self.key, data))
        await save(self, data)

    monkeypatch.setattr(Store, "async_save", count)
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await at("2026-07-01 20:00")  # brighter or darker, but on all the time
    assert [data for key, data in written if key == f"{DOMAIN}.lit"] == [[DESK]]


async def test_a_missed_last_command_is_caught_up(hass, entry, lamps, at) -> None:
    await entry.runtime_data.player.async_start(plan(evening("2026-07-01")))
    await at("2026-07-01 22:00")
    hass.states.async_set(DESK, "unavailable")
    lamps.take()
    await at("2026-07-01 23:00")
    await at("2026-07-02 00:00")
    assert entry.runtime_data.player.status is None and lamps.take() == []
    hass.states.async_set(DESK, "on")
    await at("2026-07-02 00:30")
    assert lamps.take() == [(DESK, 0)]


async def test_a_lamp_that_is_back_after_the_stop_goes_out(hass, entry, lamps, at) -> None:
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    hass.states.async_set(DESK, "unavailable")
    lamps.take()
    await entry.runtime_data.player.async_stop()
    await at("2026-07-01 18:10")
    assert lamps.take() == []
    hass.states.async_set(DESK, "on")
    await at("2026-07-01 18:20")
    assert lamps.take() == [(DESK, 0)]
    hass.states.async_set(DESK, "on")  # somebody turns it on again
    await at("2026-07-01 18:21")
    assert lamps.take() == []


async def test_a_lamp_that_missed_its_last_command_goes_out_after_the_stop(hass, entry, lamps, at) -> None:
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 19:00")
    hass.states.async_set(HALL, "unavailable")
    await at("2026-07-01 19:05")
    await entry.runtime_data.player.async_stop()
    await at("2026-07-01 19:10")
    lamps.take()
    hass.states.async_set(HALL, "on")
    await at("2026-07-01 19:20")
    assert lamps.take() == [(HALL, 0)]


async def test_unloading_keeps_the_plan_and_removing_deletes_everything(hass, hass_storage, entry, lamps, at) -> None:
    await entry.runtime_data.player.async_start(two())
    await entry.runtime_data.store.async_save(SETUP)
    assert await hass.config_entries.async_unload(entry.entry_id)
    await at("2026-07-01 18:00")
    assert lamps.take() == [] and stored(hass_storage)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await at("2026-07-01 18:01")
    assert lamps.take() == [(DESK, 200)]
    lamps.take()
    await hass.config_entries.async_remove(entry.entry_id)
    assert lamps.take() == [(DESK, 0)]
    await hass.async_block_till_done()
    assert [key for key in hass_storage if key.startswith(DOMAIN)] == []
    await at("2026-07-01 20:00")
    assert lamps.take() == []


async def test_an_open_page_hears_that_the_integration_is_gone(hass, entry, hass_ws_client) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    assert (await client.receive_json())["success"]
    assert (await client.receive_json())["event"] == {"setup": None, "status": None}
    await hass.config_entries.async_remove(entry.entry_id)
    assert (await client.receive_json())["event"] is None


def saving(setup, revision="b", before=(None,)):
    return {"type": f"{DOMAIN}/save", "setup": setup, "revision": revision, "before": list(before)}


KEPT = {**SETUP, "revision": "b"}


async def test_nobody_overwrites_what_they_have_not_seen(hass, hass_storage, entry, hass_ws_client) -> None:
    client = await hass_ws_client(hass)
    other = {"home": {}, "params": {"seed": 2}}

    async def save(*args) -> str | None:
        await client.send_json_auto_id(saving(*args))
        return (await client.receive_json()).get("error", {}).get("code")

    for missing in ("revision", "before"):
        message = saving(SETUP)
        del message[missing]
        await client.send_json_auto_id(message)
        assert (await client.receive_json())["error"]["code"] == "invalid_format"
    assert await save(SETUP, "b", ["a"]) == "outdated"  # nothing is there yet, so this comes from another time
    assert stored(hass_storage, "setup") is None
    assert await save(SETUP, "b", [None]) is None
    for before in ([], [None], ["a"]):
        assert await save(other, "c", before) == "outdated"
    assert stored(hass_storage, "setup") == KEPT == entry.runtime_data.setup
    assert await save(other, "c", ["a", "b"]) is None
    assert stored(hass_storage, "setup") == {**other, "revision": "c"}


async def test_rooms_and_settings_survive_a_restart(hass, hass_storage, entry, hass_ws_client) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(saving(SETUP))
    assert (await client.receive_json())["success"]
    assert await hass.config_entries.async_reload(entry.entry_id)
    await client.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    assert (await client.receive_json())["success"]
    assert (await client.receive_json())["event"] == {"setup": KEPT, "status": None}


@pytest.mark.parametrize("what", ["plan", "lit"])
async def test_a_broken_file_does_not_prevent_removing(hass, hass_storage, lamps, at, what, caplog) -> None:
    await at("2026-07-01 20:30")
    store(hass_storage, "plan", two())
    store(hass_storage, "lit", [DESK])
    store(hass_storage, "setup", SETUP)
    store(hass_storage, what, 5)
    entry = MockConfigEntry(domain=DOMAIN)
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    await hass.config_entries.async_remove(entry.entry_id)
    assert lamps.take() == ([(DESK, 0)] if what == "plan" else [])
    assert [key for key in hass_storage if key.startswith(DOMAIN)] == []
    assert "TypeError" in caplog.text  # and somebody can find out what happened
    caplog.clear()


async def test_a_plan_without_a_night_is_none(hass, hass_storage, lamps, at) -> None:
    store(hass_storage, "plan", plan())
    await at("2026-07-01 12:00")
    assert (await begin(hass)).runtime_data.player.status is None


async def test_disabling_with_a_lamp_that_says_no(hass, hass_storage, entry, lamps, at) -> None:
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 19:00")
    lamps.take()
    lamps.broken.add(DESK)
    await hass.config_entries.async_set_disabled_by(entry.entry_id, ConfigEntryDisabler.USER)
    assert sorted(lamps.take()) == [(DESK, 0), (HALL, 0)]
    assert stored(hass_storage, "lit") == [DESK]


async def test_disabling_turns_the_lamps_off(hass, hass_storage, entry, lamps, at) -> None:
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 19:00")
    hass.states.async_set(HALL, "unavailable")
    lamps.take()
    await hass.config_entries.async_set_disabled_by(entry.entry_id, ConfigEntryDisabler.USER)
    assert lamps.take() == [(DESK, 0)]
    assert stored(hass_storage, "lit") == [HALL]  # nobody could reach it, that is still to be done
    await at("2026-07-01 20:00")
    assert lamps.take() == []
    hass.states.async_set(HALL, "on")
    await hass.config_entries.async_set_disabled_by(entry.entry_id, None)
    await at("2026-07-01 20:01")
    assert sorted(lamps.take()) == [(DESK, 50), (HALL, 0)]


async def test_a_command_under_way_ends_before_the_lamp_goes_out(hass, entry, lamps, at) -> None:
    lamps.slow[DESK] = asyncio.Event()
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    task = hass.async_create_task(hass.config_entries.async_set_disabled_by(entry.entry_id, ConfigEntryDisabler.USER))
    await at("2026-07-01 18:00:01")
    lamps.slow.clear()
    await at("2026-07-01 18:01:30")
    await task
    assert lamps.take() == [(DESK, 200), (DESK, 0)]


async def test_an_unloaded_player_does_nothing(hass, hass_storage, entry, lamps, at) -> None:
    player = entry.runtime_data.player
    await player.async_start(two())
    assert await hass.config_entries.async_unload(entry.entry_id)
    player.async_run()  # Home Assistant has started just now
    for action in (player.async_stop(), player.async_start(plan(evening("2026-07-01")))):
        with pytest.raises(HomeAssistantError):
            await action
    await at("2026-07-01 18:00")
    assert lamps.take() == [] and stored(hass_storage) == two()


async def test_a_lamp_of_the_old_plan_that_comes_back_goes_out(hass, entry, lamps, at) -> None:
    player = entry.runtime_data.player
    await player.async_start(two())
    await at("2026-07-01 18:00")
    hass.states.async_set(DESK, "unavailable")
    lamps.take()
    await player.async_start({"lamps": [HALL], "nights": [night("2026-07-01", [21 * H, 0, 0, 10, None], [22 * H, 0, 0, 0, None])]})
    await at("2026-07-01 18:10")
    assert lamps.take() == []
    hass.states.async_set(DESK, "on")
    await at("2026-07-01 18:20")
    assert lamps.take() == [(DESK, 0)]


async def test_a_new_plan_goes_on_without_a_flicker(hass, entry, lamps, at) -> None:
    player = entry.runtime_data.player
    await player.async_start(two())
    await at("2026-07-01 18:00")
    lamps.take()
    await player.async_start(two())
    await at("2026-07-01 18:01")
    assert lamps.take() == [(DESK, 200)]


async def test_a_restart_does_not_forget_a_lamp(hass, hass_storage, entry, lamps, at) -> None:
    """The last command was missed and the plan is gone, but the lamp is still owed its off command."""
    await entry.runtime_data.player.async_start(plan(evening("2026-07-01")))
    await at("2026-07-01 18:00")
    assert stored(hass_storage, "lit") == [DESK]
    await at("2026-07-01 22:00")
    hass.states.async_set(DESK, "unavailable")
    await at("2026-07-01 23:00")
    await at("2026-07-02 00:00")
    assert stored(hass_storage) is None and stored(hass_storage, "lit") == [DESK]
    assert await hass.config_entries.async_reload(entry.entry_id)
    await at("2026-07-02 09:00")
    lamps.take()
    hass.states.async_set(DESK, "on")
    await at("2026-07-02 09:01")
    assert lamps.take() == [(DESK, 0)]
    assert stored(hass_storage, "lit") is None
    hass.states.async_set(DESK, "unavailable")  # from now on it belongs to the people again
    hass.states.async_set(DESK, "on")
    await at("2026-07-02 09:02")
    assert lamps.take() == []


async def test_after_a_power_cut(hass, hass_storage, entry, lamps, at) -> None:
    """Many lamps go on when they get power again, and nobody is there to turn them off."""
    async def cut() -> None:
        for entity_id in (DESK, HALL):
            hass.states.async_set(entity_id, "unavailable")
            hass.states.async_set(entity_id, "on")

    await entry.runtime_data.player.async_start(two())
    await cut()
    await at("2026-07-01 17:00")
    assert lamps.take() == []  # the vacation has not begun, somebody is still there
    await at("2026-07-01 18:00")
    assert sorted(lamps.take()) == [(DESK, 200), (HALL, 0)]
    await cut()
    await at("2026-07-01 18:30")
    assert lamps.take() == [(HALL, 0)]  # the desk is meant to be on
    await at("2026-07-01 23:30")
    lamps.take()
    await cut()
    await at("2026-07-02 03:00")
    assert sorted(lamps.take()) == [(DESK, 0), (HALL, 0)]
    hass.states.async_set(DESK, "off")
    hass.states.async_set(DESK, "on")  # but whoever waters the plants may use the switch
    await at("2026-07-02 03:01")
    assert lamps.take() == []
    hass.states.async_set(DESK, "off")
    assert await hass.config_entries.async_reload(entry.entry_id)  # Home Assistant had no power either
    await at("2026-07-02 03:02")
    assert lamps.take() == [(HALL, 0)]
    hass.states.async_set(DESK, "unavailable")
    hass.states.async_set(DESK, "unknown")  # some lamps come back in two steps
    hass.states.async_set(DESK, "on")
    await at("2026-07-02 03:03")
    assert lamps.take() == [(DESK, 0)]
    await entry.runtime_data.player.async_stop()
    await cut()
    await at("2026-07-02 03:04")
    assert lamps.take() == []


async def test_a_lamp_that_is_back_does_not_wait_for_the_pause(hass, entry, lamps, at) -> None:
    lamps.broken.add(DESK)
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    lamps.broken.clear()
    lamps.take()
    hass.states.async_set(DESK, "unavailable")
    hass.states.async_set(DESK, "off")
    await at("2026-07-01 18:00:01")
    assert lamps.take() == [(DESK, 200)]


@pytest.mark.parametrize("fold", [0, 1])
async def test_the_hour_that_comes_twice(hass, hass_storage, lamps, freezer, monkeypatch, fold) -> None:
    """In October 02:05 comes twice; the clock must neither run hot nor send too early."""
    store(hass_storage, "plan", plan(night("2026-10-24", [20 * H, 0, 0, 90, None], [int(26.5 * H), 0, 0, 0, None])))
    store(hass_storage, "lit", [DESK])
    freezer.move_to(datetime(2026, 10, 25, 2, 5, fold=fold, tzinfo=ZONE))
    timers = []
    real = player_module.async_track_point_in_time

    def track(hass, action, when):
        timers.append(when)
        return real(hass, action, when) if len(timers) < 100 else lambda: None

    monkeypatch.setattr(player_module, "async_track_point_in_time", track)
    await begin(hass)
    for _ in range(500):
        await asyncio.sleep(0)
    assert lamps.take() == [(DESK, 0 if fold else 90)]  # half past two is the first one
    assert [when.isoformat() for when in timers] == [f"2026-10-25T0{fold}:30:00+00:00"]  # the last command, or an hour later the end of the night


def test_times_are_those_on_the_wall(hass) -> None:
    from homeassistant.util import dt as dt_util

    dt_util.set_default_time_zone(ZONE)
    assert due_at(night("2026-07-01"), [25 * H]).isoformat() == "2026-07-01T23:00:00+00:00"
    assert due_at(night("2026-03-29"), [18 * H]).isoformat() == "2026-03-29T16:00:00+00:00"  # the clocks changed that morning
    assert due_at(night("2026-10-25"), [18 * H]).isoformat() == "2026-10-25T17:00:00+00:00"


BAD = {
    "no lamp": {"lamps": [], "nights": two()["nights"]},
    "no light": {"lamps": ["switch.pump", HALL], "nights": two()["nights"]},
    "no text": {"lamps": [1, HALL], "nights": two()["nights"]},
    "twice": {"lamps": [DESK, DESK], "nights": two()["nights"]},
    "no night": plan(),
    "too many": plan(*(evening(f"20{year}-07-01") for year in range(30, 91))),
    "no command": plan(night("2026-07-01")),
    "no date": plan(evening("tomorrow")),
    "order of nights": plan(evening("2026-07-02"), evening("2026-07-01")),
    "same night": plan(evening("2026-07-01"), evening("2026-07-01")),
    "nights overlap": plan(night("2026-07-01", [20 * H, 0, 0, 9, None], [42 * H + 1, 0, 0, 0, None]), evening("2026-07-02")),
    "start of the calendar": plan(evening("0001-01-01"), evening("2026-07-01")),
    "end of the calendar": plan(evening("3000-01-01")),
    "order of commands": plan(night("2026-07-01", [20 * H, 0, 0, 9, None], [19 * H, 0, 0, 0, None])),
    "too late": plan(night("2026-07-01", [20 * H, 0, 0, 9, None], [49 * H, 0, 0, 0, None])),
    "short command": plan(night("2026-07-01", [20 * H, 0, 0, 0])),
    "long command": plan(night("2026-07-01", [20 * H, 0, 0, 0, None, "desk"])),
    "unknown lamp": plan(night("2026-07-01", [20 * H, 2, 0, 0, None])),
    "negative lamp": plan(night("2026-07-01", [20 * H, -1, 0, 0, None])),
    "half lamp": plan(night("2026-07-01", [20 * H, 0.5, 0, 0, None])),
    "endless transition": plan(night("2026-07-01", [20 * H, 0, 9999, 0, None])),
    "too bright": plan(night("2026-07-01", [20 * H, 0, 0, 256, None], [21 * H, 0, 0, 0, None])),
    "half bright": plan(night("2026-07-01", [20 * H, 0, 0, 9.5, None], [21 * H, 0, 0, 0, None])),
    "hue": plan(night("2026-07-01", [20 * H, 0, 0, 9, [361, 50]], [21 * H, 0, 0, 0, None])),
    "saturation": plan(night("2026-07-01", [20 * H, 0, 0, 9, [30, 101]], [21 * H, 0, 0, 0, None])),
    "color with one value": plan(night("2026-07-01", [20 * H, 0, 0, 9, [30]], [21 * H, 0, 0, 0, None])),
    "kelvin": plan(night("2026-07-01", [20 * H, 0, 0, 9, 100], [21 * H, 0, 0, 0, None])),
    "text as time": plan(night("2026-07-01", ["20:00", 0, 0, 0, None])),
    "true as time": plan(night("2026-07-01", [True, 0, 0, 0, None])),
    "stays on": plan(night("2026-07-01", [20 * H, 0, 0, 9, None], [21 * H, 1, 0, 0, None])),
    "something else": {**two(), "evenings": []},
    "begun": {**two(), "begun": True},
    "nothing": None,
}


def test_a_good_plan_passes() -> None:
    assert PLAN(json.loads(json.dumps(two()))) == two()
    assert PLAN(plan(evening("20260701"), evening("20260702"))) == two()


@pytest.mark.parametrize("name", BAD)
def test_a_bad_plan_is_refused(name) -> None:
    with pytest.raises(vol.Invalid):
        PLAN(json.loads(json.dumps(BAD[name])))


async def test_the_card_never_gets_the_plan(hass, hass_storage, entry, lamps, at, hass_ws_client) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    assert (await client.receive_json())["success"]
    assert (await client.receive_json())["event"] == {"setup": None, "status": None}
    await client.send_json_auto_id(saving(SETUP))
    assert (await client.receive_json())["success"]
    assert (await client.receive_json())["event"] == {"setup": KEPT, "status": None}
    assert hass_storage[f"{DOMAIN}.setup"]["data"] == KEPT
    await client.send_json_auto_id({"type": f"{DOMAIN}/start", "plan": two()})
    answers = [await client.receive_json(), await client.receive_json()]
    assert next(a["event"] for a in answers if a["type"] == "event") == {"setup": KEPT, "status": {"nights": 2, "first": "2026-07-01", "last": "2026-07-02"}}
    assert next(a for a in answers if a["type"] == "result")["success"]
    assert stored(hass_storage) == two()


REAL = [[["desk", 64801, 64999]]]  # an evening as the browser holds it


@pytest.mark.parametrize("message", [
    {"setup": {"home": {"recorded": {"evenings": REAL}}, "params": {}}},
    {"setup": {"home": {}, "params": {"recorded": REAL}}},
    {"setup": {"home": {}, "params": {"more": REAL}}},
    {"setup": {"home": {}, "params": {}, "recorded": REAL}},
    {"setup": {"home": {"recorded": REAL}}},
    {"setup": REAL},
    {"plan": {**two(), "recorded": REAL}},
    {"plan": plan(night("2026-07-01", [64801, 0, 0, 9, None]))},
    {"plan": REAL},
])
async def test_real_evenings_are_refused_and_not_even_logged(hass, hass_storage, entry, hass_ws_client, caplog, message) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(saving(message["setup"]) if "setup" in message else {**message, "type": f"{DOMAIN}/start"})
    answer = await client.receive_json()
    assert answer["error"]["code"] == "invalid_format" and "64801" not in str(answer)
    assert [key for key in hass_storage if key.startswith(DOMAIN)] == []
    assert not [r for r in caplog.records if r.levelname != "DEBUG" and "64801" in r.getMessage()]


async def test_what_others_may_do(hass, hass_storage, entry, lamps, at, hass_ws_client, hass_read_only_access_token) -> None:
    entry.runtime_data.setup = SETUP
    client = await hass_ws_client(hass, hass_read_only_access_token)
    for message in (saving(SETUP), {"type": f"{DOMAIN}/start", "plan": two()}):
        await client.send_json_auto_id(message)
        assert (await client.receive_json())["error"]["code"] == "unauthorized"
    assert [key for key in hass_storage if key.startswith(DOMAIN)] == []
    await entry.runtime_data.player.async_start(two())
    await client.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    assert (await client.receive_json())["success"]
    # Home and settings would be enough to calculate when which lamp goes on.
    assert (await client.receive_json())["event"] == {"setup": None, "status": {"nights": 2, "first": "2026-07-01", "last": "2026-07-02"}}
    await client.send_json_auto_id({"type": f"{DOMAIN}/stop"})
    answers = [await client.receive_json(), await client.receive_json()]
    assert {"setup": None, "status": None} in [a.get("event") for a in answers]
    assert entry.runtime_data.player.status is None


async def test_an_open_card_survives_a_reload(hass, entry, lamps, at, hass_ws_client) -> None:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    assert (await client.receive_json())["success"]
    assert (await client.receive_json())["event"]["status"] is None
    assert await hass.config_entries.async_reload(entry.entry_id)
    assert (await client.receive_json())["event"]["status"] is None
    await entry.runtime_data.player.async_start(two())
    assert (await client.receive_json())["event"]["status"]["nights"] == 2


async def test_a_vacation_that_is_already_over_is_refused(hass, hass_storage, entry, lamps, at, hass_ws_client) -> None:
    client = await hass_ws_client(hass)
    await at("2026-07-01 22:59")  # the last evening may be under way
    await client.send_json_auto_id({"type": f"{DOMAIN}/start", "plan": plan(evening("2026-07-01"))})
    assert (await client.receive_json())["success"]
    await entry.runtime_data.player.async_stop()
    await at("2026-07-01 23:00")
    await client.send_json_auto_id({"type": f"{DOMAIN}/start", "plan": plan(evening("2026-07-01"))})
    assert (await client.receive_json())["error"]["code"] == "evening_over"
    assert entry.runtime_data.player.status is None and stored(hass_storage) is None
    await client.send_json_auto_id({"type": f"{DOMAIN}/start", "plan": two()})  # tomorrow is still to come
    assert (await client.receive_json())["success"]


async def test_without_an_entry_the_card_gets_an_error(hass, hass_ws_client, caplog) -> None:
    assert await async_setup_component(hass, DOMAIN, {})
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": f"{DOMAIN}/subscribe"})
    assert (await client.receive_json())["error"]["code"] == "not_found"
    assert not [r for r in caplog.records if r.levelname == "ERROR"]  # the card asks every ten seconds


async def test_the_card_can_translate_that_nothing_is_running(hass, entry, hass_ws_client) -> None:
    client, player = await hass_ws_client(hass), entry.runtime_data.player
    await hass.config_entries.async_unload(entry.entry_id)
    for message in (saving(SETUP), {"type": f"{DOMAIN}/start", "plan": two()}, {"type": f"{DOMAIN}/stop"}):
        await client.send_json_auto_id(message)
        error = (await client.receive_json())["error"]
        assert (error["translation_domain"], error["translation_key"]) == (DOMAIN, "not_running")
        assert error["message"] == "Vacation Light is not running"
    with pytest.raises(HomeAssistantError) as closed:  # unloaded while the command was waiting
        await player.async_stop()
    assert closed.value.translation_key == "not_running"


def test_a_changed_card_gets_a_new_address(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(integration, "WWW", tmp_path)
    (tmp_path / "card.js").write_text("1")
    before = integration._version()
    assert before == integration._version()
    (tmp_path / "card.js").write_text("2")
    assert before != integration._version()


async def test_only_program_code_is_public(hass, entry, hass_client_no_auth) -> None:
    from homeassistant.components.frontend import DATA_EXTRA_MODULE_URL

    url = next(u for u in hass.data[DATA_EXTRA_MODULE_URL].urls if DOMAIN in u)
    client = await hass_client_no_auth()
    www = Path(__file__).parents[1] / "custom_components" / DOMAIN / "www"
    for path in www.iterdir():
        answer = await client.get(url.replace("card.js", path.name))
        assert answer.status == 200 and "javascript" in answer.headers["Content-Type"]
        assert await answer.text() == path.read_text()
    assert (await client.get(url.replace("card.js", "../player.py"))).status == 404
    assert {path.suffix for path in www.iterdir()} == {".js"}


async def test_the_entry_is_created_once(hass) -> None:
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "user"})
    assert result["type"] == "form"
    result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    assert result["type"] == "create_entry" and result["data"] == {}
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "user"})
    assert result["type"] == "abort" and result["reason"] == "single_instance_allowed"
