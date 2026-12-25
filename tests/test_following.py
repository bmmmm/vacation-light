"""Lamps that do not follow the plan: once a night they go off, and a sensor tells. Everything here is invented."""

from __future__ import annotations

from conftest import DESK, HALL, H, begin, evening, night, plan, store, stored, two
import pytest

from homeassistant.config_entries import ConfigEntryDisabler

PROBLEM = "binary_sensor.vacation_light_problem"


@pytest.fixture
def problem(hass):
    """Return whether the sensor says that something is wrong."""
    return lambda: {"on": True, "off": False}[hass.states.get(PROBLEM).state]


@pytest.fixture
async def evening_over(entry, lamps, at):
    """One evening is played and all lamps have followed. It is 23:00, the vacation goes on until midnight."""

    async def play(what) -> None:
        lamps.obey = True
        await entry.runtime_data.player.async_start(what)
        for time in ("18:00", "19:00", "19:05", "20:00", "23:00"):
            await at(f"2026-07-01 {time}")
        lamps.take()

    return play


async def test_a_lamp_that_came_on_by_itself_goes_off_once_a_night(hass, evening_over, lamps, at) -> None:
    await evening_over(two())
    hass.states.async_set(HALL, "on")  # a timer in the app of its maker
    await at("2026-07-01 23:59")
    assert lamps.take() == []
    await at("2026-07-02 00:00")
    assert lamps.take() == [(HALL, 0)]
    hass.states.async_set(HALL, "on")  # somebody wants it like this
    for time in ("00:01", "01:00", "12:00", "17:59"):
        await at(f"2026-07-02 {time}")
    assert lamps.take() == []


async def test_a_lamp_that_somebody_turns_on_stays_on_until_the_night_is_over(hass, entry, lamps, at) -> None:
    """Somebody waters the plants. The commands for other lamps go on."""
    lamps.obey = True
    await entry.runtime_data.player.async_start(two())
    for time in ("18:00", "19:00", "19:05"):
        await at(f"2026-07-01 {time}")
    hass.states.async_set(HALL, "on")
    lamps.take()
    await at("2026-07-01 20:00")
    await at("2026-07-01 23:00")
    assert lamps.take() == [(DESK, 50), (DESK, 0)]


async def test_home_assistant_was_off_when_the_vacation_ended(hass, hass_storage, lamps, at, problem) -> None:
    """The people are back and have their lamps on."""
    store(hass_storage, "plan", plan(night("2026-07-01", [18 * H, 0, 0, 90, None], [23 * H, 0, 0, 0, None])))
    hass.states.async_set(DESK, "on")
    hass.states.async_set(HALL, "on")
    await at("2026-07-03 19:00")
    entry = await begin(hass)
    await at("2026-07-03 19:01")
    assert entry.runtime_data.player.status is None and lamps.take() == []
    await at("2026-07-03 19:30")
    assert not problem()


async def test_the_last_night_is_no_exception(hass, hass_storage, entry, evening_over, lamps, at) -> None:
    await evening_over(plan(evening("2026-07-01")))
    hass.states.async_set(DESK, "on")
    lamps.broken.add(DESK)
    await at("2026-07-02 00:00")
    assert lamps.take() == [(DESK, 0)]
    assert entry.runtime_data.player.status is None and stored(hass_storage, "lit") == [DESK]
    lamps.broken.clear()
    await at("2026-07-02 00:01:01")  # it said no, so it is asked again although the vacation is over
    assert lamps.take() == [(DESK, 0)]
    assert stored(hass_storage, "lit") is None
    hass.states.async_set(DESK, "on")
    await at("2026-07-02 01:00")
    assert lamps.take() == []


async def test_a_stop_after_the_last_command_leaves_the_lamps_to_the_people(hass, entry, evening_over, lamps, at) -> None:
    await evening_over(plan(evening("2026-07-01")))
    await entry.runtime_data.player.async_stop()
    hass.states.async_set(DESK, "on")
    await at("2026-07-02 00:00")
    await at("2026-07-02 09:00")
    assert lamps.take() == []


async def test_a_restart_after_the_last_command(hass, entry, evening_over, lamps, at) -> None:
    await evening_over(plan(evening("2026-07-01")))
    await at("2026-07-01 23:30")
    assert await hass.config_entries.async_reload(entry.entry_id)
    await at("2026-07-01 23:31")
    lamps.take()
    hass.states.async_set(DESK, "on")
    await at("2026-07-02 00:00")
    assert lamps.take() == [(DESK, 0)]


async def test_a_night_ends_when_the_next_one_begins(hass, entry, lamps, at) -> None:
    lamps.obey = True
    first = night("2026-07-01", [20 * H, 0, 0, 90, None], [23 * H + 1800, 0, 0, 0, None])
    second = night("2026-07-02", [600, 1, 0, 80, None], [1200, 1, 0, 0, None])
    await entry.runtime_data.player.async_start(plan(first, second))
    await at("2026-07-01 20:00")
    await at("2026-07-01 23:30")
    hass.states.async_set(DESK, "on")
    hass.states.async_set(HALL, "on")  # its next command is due at the same moment
    lamps.take()
    await at("2026-07-02 00:10")
    assert sorted(lamps.take()) == [(DESK, 0), (HALL, 80)]
    assert entry.runtime_data.player.status["nights"] == 1
    await at("2026-07-02 00:20")
    assert lamps.take() == [(HALL, 0)]


async def test_no_problem_while_all_lamps_follow(hass, entry, lamps, at, problem, caplog) -> None:
    lamps.obey = True
    await entry.runtime_data.player.async_start(plan(evening("2026-07-01")))
    for hour in range(17, 24):
        for minute in range(0, 60, 5):
            await at(f"2026-07-01 {hour}:{minute:02}")
            assert not problem()
    await at("2026-07-02 00:00")
    await at("2026-07-02 09:00")
    assert not problem() and "does not follow" not in caplog.text


async def test_a_lamp_that_stays_dark(hass, entry, lamps, at, problem, caplog) -> None:
    """It takes every command without an error and does nothing."""
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await at("2026-07-01 18:04:58")
    assert not problem()
    await at("2026-07-01 18:05")
    assert problem()
    assert set(hass.states.get(PROBLEM).attributes) == {"device_class", "friendly_name"}  # everybody can read them
    hass.states.async_set(DESK, "off", {"brightness": None})  # says it again
    await at("2026-07-01 18:30")
    assert [r.getMessage() for r in caplog.records if "does not follow" in r.getMessage()] == [f"{DESK} does not follow the plan"]
    hass.states.async_set(DESK, "on")
    await at("2026-07-01 18:31")
    assert not problem()


async def test_a_lamp_that_is_on_against_the_plan(hass, evening_over, lamps, at, problem) -> None:
    await evening_over(two())
    hass.states.async_set(HALL, "on")
    await at("2026-07-01 23:05")
    assert problem()
    await at("2026-07-02 00:00")
    assert lamps.take() == [(HALL, 0)] and not problem()


async def test_a_lamp_that_is_on_against_the_plan_is_deleted(hass, evening_over, lamps, at, problem) -> None:
    await evening_over(two())
    hass.states.async_set(HALL, "on")
    await at("2026-07-01 23:05")
    assert problem()
    hass.states.async_remove(HALL)
    await at("2026-07-01 23:06")
    assert not problem()


async def test_short_deviations_do_not_add_up(hass, entry, lamps, at, problem) -> None:
    lamps.obey = True
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    for minute in range(1, 40, 4):
        hass.states.async_set(DESK, "off")
        await at(f"2026-07-01 18:{minute + 3:02}")
        hass.states.async_set(DESK, "on")
        await at(f"2026-07-01 18:{minute + 3:02}:30")
        assert not problem()


async def test_two_lamps_at_the_same_time(hass, entry, lamps, at, problem) -> None:
    await entry.runtime_data.player.async_start(two())
    hass.states.async_set(HALL, "on")
    await at("2026-07-01 18:00")
    await at("2026-07-01 18:05")
    hass.states.async_set(HALL, "off")
    await at("2026-07-01 18:06")
    assert problem()  # the desk is still dark
    hass.states.async_set(DESK, "on")
    await at("2026-07-01 18:07")
    assert not problem()


@pytest.mark.parametrize("gone", ["unavailable", "unknown", None])
async def test_a_lamp_that_is_gone_while_it_should_be_on(hass, entry, lamps, at, problem, gone) -> None:
    lamps.obey = True
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    hass.states.async_set(DESK, gone) if gone else hass.states.async_remove(DESK)
    await at("2026-07-01 18:05")
    assert problem()


async def test_a_lamp_that_was_gone_before_its_first_command(hass, entry, lamps, at, problem) -> None:
    hass.states.async_set(DESK, "unavailable")
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    assert not problem()
    await at("2026-07-01 18:05")
    assert problem() and lamps.take() == []


async def test_a_dark_lamp_that_refuses_to_go_off(hass, entry, lamps, at, problem) -> None:
    lamps.obey = True
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await at("2026-07-01 22:59")
    hass.states.async_set(DESK, "off")
    lamps.broken.add(DESK)
    await at("2026-07-01 23:00")
    await at("2026-07-01 23:30")
    assert (DESK, 0) in lamps.take() and not problem()


@pytest.mark.parametrize("gone", ["unavailable", "unknown", None])
async def test_a_lamp_without_power_is_as_dark_as_it_should_be(hass, evening_over, at, problem, gone) -> None:
    await evening_over(two())
    hass.states.async_set(DESK, gone) if gone else hass.states.async_remove(DESK)
    await at("2026-07-01 23:30")
    assert not problem()


async def test_nobody_knows_whether_a_lamp_went_off(hass, entry, lamps, at, problem) -> None:
    """It was on when it was last seen, so it counts until it is back, also after the vacation."""
    lamps.obey = True
    await entry.runtime_data.player.async_start(plan(evening("2026-07-01")))
    await at("2026-07-01 18:00")
    await at("2026-07-01 22:59")
    hass.states.async_set(DESK, "unavailable")
    await at("2026-07-01 23:00")
    await at("2026-07-01 23:05")
    assert problem()
    await at("2026-07-02 09:00")
    assert entry.runtime_data.player.status is None and problem()
    lamps.take()
    hass.states.async_set(DESK, "on")
    await at("2026-07-02 09:01")
    assert lamps.take() == [(DESK, 0)] and not problem()


async def test_a_lamp_that_never_says_what_it_does(hass, entry, lamps, at, problem) -> None:
    """Once it has taken its off command there is nothing left to complain about."""
    hass.states.async_set(DESK, "unknown")
    await entry.runtime_data.player.async_start(plan(night("2026-07-01", [18 * H, 0, 0, 90, None], [18 * H + 60, 0, 0, 0, None])))
    await at("2026-07-01 18:00")
    await at("2026-07-01 18:01")
    await at("2026-07-01 18:30")
    assert not problem()


async def test_a_lamp_that_does_not_go_off_at_the_end(hass, entry, lamps, at, problem) -> None:
    lamps.obey = True
    await entry.runtime_data.player.async_start(plan(evening("2026-07-01")))
    for time in ("18:00", "19:00", "19:05", "20:00", "22:59"):
        await at(f"2026-07-01 {time}")
    lamps.obey = False
    await at("2026-07-01 23:00")
    await at("2026-07-01 23:05")
    assert problem()
    await at("2026-07-02 00:00")
    await at("2026-07-02 09:00")
    assert entry.runtime_data.player.status is None and problem()
    hass.states.async_set(DESK, "off")
    await at("2026-07-02 09:01")
    assert not problem()
    hass.states.async_set(DESK, "on")  # now it belongs to the people
    await at("2026-07-02 09:30")
    assert not problem()


ASSUMED = {"assumed_state": True}


async def test_a_state_that_is_only_assumed_settles_nothing_at_once(hass, entry, lamps, at, problem) -> None:
    """The cloud refuses: every command looks as if it had worked, until the lamp is asked what it does."""
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    for minute in range(5):
        hass.states.async_set(DESK, "on", ASSUMED)
        await at(f"2026-07-01 18:0{minute}:30")
        hass.states.async_set(DESK, "off")
        await at(f"2026-07-01 18:0{minute}:50")
    hass.states.async_set(DESK, "on", ASSUMED)
    await at("2026-07-01 18:05:30")
    assert not problem()  # perhaps it has worked this time
    hass.states.async_set(DESK, "off")
    await at("2026-07-01 18:05:31")
    assert problem()
    hass.states.async_set(DESK, "on", ASSUMED)
    await at("2026-07-01 18:09")
    assert problem()
    hass.states.async_set(DESK, "on")
    await at("2026-07-01 18:09:01")
    assert not problem()


async def test_an_assumed_state_that_nobody_denies_is_believed(hass, entry, lamps, at, problem) -> None:
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await at("2026-07-01 18:05")
    assert problem()
    hass.states.async_set(DESK, "on", ASSUMED)
    await at("2026-07-01 18:08")
    hass.states.async_set(DESK, "on", {**ASSUMED, "brightness": 90})  # says nothing new
    await at("2026-07-01 18:09:58")
    assert problem()
    await at("2026-07-01 18:10:01")
    assert not problem()
    hass.states.async_set(DESK, "off")  # a new case with five minutes of its own
    await at("2026-07-01 18:14:59")
    assert not problem()
    await at("2026-07-01 18:15:01")
    assert problem()


# What a lamp shows around its command, the last state is only assumed. It does what it is told, so nothing is wrong.
@pytest.mark.parametrize("before", [["off"], ["unavailable"], ["unavailable", "off"], ["off", "unavailable", "off"], ["unknown", "off"]])
async def test_a_lamp_that_only_assumes_what_it_was_told(hass, entry, lamps, at, problem, before) -> None:
    hass.states.async_set(DESK, before[0])
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    for state in before[1:]:
        hass.states.async_set(DESK, state)
        await at("2026-07-01 18:00:01")
    hass.states.async_set(DESK, "on", ASSUMED)
    for minute in range(1, 60):
        await at(f"2026-07-01 18:{minute:02}")
        assert not problem()
    await at("2026-07-01 23:00")
    hass.states.async_set(DESK, "on", {"brightness": 7})  # still on its way out
    await at("2026-07-01 23:00:01")
    hass.states.async_set(DESK, "off", ASSUMED)
    for minute in range(1, 60):
        await at(f"2026-07-01 23:{minute:02}")
        assert not problem()


async def test_a_lamp_with_power_again_that_only_assumes_it_went_off(hass, evening_over, lamps, at, problem) -> None:
    await evening_over(two())
    hass.states.async_set(HALL, "unavailable")
    lamps.obey = False
    hass.states.async_set(HALL, "on")
    await at("2026-07-01 23:01")
    assert lamps.take() == [(HALL, 0)]
    hass.states.async_set(HALL, "off", ASSUMED)
    for minute in range(2, 30):
        await at(f"2026-07-01 23:{minute:02}")
        assert not problem()


async def test_every_change_between_on_and_off_has_its_own_five_minutes(hass, entry, lamps, at, problem) -> None:
    """The hall is meant to be on for five minutes only and never says that it was."""
    await entry.runtime_data.player.async_start(two())
    hass.states.async_set(DESK, "on")
    await at("2026-07-01 18:00")
    await at("2026-07-01 19:00")
    hass.states.async_set(HALL, "on", ASSUMED)
    await at("2026-07-01 19:05")
    assert not problem()
    await at("2026-07-01 19:09:58")
    assert not problem()
    await at("2026-07-01 19:10")
    assert problem()  # it did not go off


@pytest.mark.parametrize("sure", [{}, ASSUMED])
async def test_somebody_ends_the_vacation_and_turns_a_lamp_on(hass, entry, lamps, at, problem, sure) -> None:
    """That the lamp went off before is only assumed. It belongs to the people all the same."""
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    hass.states.async_set(DESK, "on")
    await at("2026-07-01 18:30")
    await entry.runtime_data.player.async_stop()
    await at("2026-07-01 18:30:01")
    hass.states.async_set(DESK, "off", ASSUMED)
    await at("2026-07-01 18:32")
    hass.states.async_set(DESK, "on", sure)
    for minute in range(33, 60):
        await at(f"2026-07-01 18:{minute}")
        assert not problem()


async def test_a_problem_that_goes_on_is_told_once(hass, entry, lamps, at, problem, caplog) -> None:
    """The lamp loses its power while it is on. The next command, to go off, changes nothing about that."""
    lamps.obey = True
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await at("2026-07-01 22:30")
    hass.states.async_set(DESK, "unavailable")
    await at("2026-07-01 22:35")
    for time in ("22:36", "23:00", "23:01", "23:06", "23:30"):
        await at(f"2026-07-01 {time}")
        assert problem()
    assert caplog.text.count("does not follow") == 1
    lamps.obey = False
    hass.states.async_set(DESK, "off", ASSUMED)
    await at("2026-07-01 23:31")
    assert problem()
    await at("2026-07-01 23:36")
    assert not problem()


async def test_a_lamp_that_can_only_assume(hass, entry, lamps, at, problem) -> None:
    hass.states.async_set(DESK, "off", ASSUMED)
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    for state in ("on", "off", "on"):  # somebody switches it off and on again
        hass.states.async_set(DESK, state, ASSUMED)
    await at("2026-07-01 18:30")
    assert not problem()


async def test_the_next_command_asks_for_what_the_lamp_shows(hass, entry, lamps, at, problem) -> None:
    """It stayed dark, now it should. That this is only assumed makes no difference."""
    hass.states.async_set(DESK, "off", ASSUMED)
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await at("2026-07-01 18:05")
    assert problem()
    await at("2026-07-01 23:00")
    assert not problem()


async def test_before_the_first_command_no_lamp_is_wrong(hass, entry, lamps, at, problem) -> None:
    hass.states.async_set(DESK, "on")
    await entry.runtime_data.player.async_start(two())
    hass.states.async_set(HALL, "on")
    await at("2026-07-01 17:59")
    assert not problem()


async def test_another_plan_that_begins_later(hass, entry, lamps, at, problem) -> None:
    """The lamps of the plan before go off, then they belong to the people until the first command."""
    lamps.obey = True
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await entry.runtime_data.player.async_start(plan(evening("2026-07-03")))
    await at("2026-07-01 18:01")
    assert lamps.take() == [(DESK, 200), (DESK, 0)]
    hass.states.async_set(DESK, "on")
    await at("2026-07-01 18:30")
    assert not problem()


async def test_a_lamp_that_is_still_on_when_another_plan_begins(hass, entry, lamps, at) -> None:
    """The plan before has turned it on and off, then somebody turned it on. It is treated like every other lamp."""
    lamps.obey = True
    await entry.runtime_data.player.async_start(two())
    for time in ("18:00", "19:00", "19:01"):
        await at(f"2026-07-01 {time}")
    await entry.runtime_data.player.async_start(plan(evening("2026-07-03")))
    await at("2026-07-01 19:02")
    hass.states.async_set(HALL, "on")
    lamps.take()
    await at("2026-07-03 17:59")
    assert lamps.take() == []
    await at("2026-07-03 18:00")
    assert sorted(lamps.take()) == [(DESK, 200), (HALL, 0)]


async def test_a_stop_settles_the_problem(hass, entry, lamps, at, problem) -> None:
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await at("2026-07-01 18:05")
    assert problem()
    await entry.runtime_data.player.async_stop()
    await at("2026-07-01 18:06")
    assert not problem()
    await at("2026-07-01 18:30")
    assert not problem()


async def test_nothing_is_reported_once_the_integration_is_off(hass, entry, lamps, at, caplog) -> None:
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await hass.config_entries.async_set_disabled_by(entry.entry_id, ConfigEntryDisabler.USER)
    await at("2026-07-01 18:30")
    assert "does not follow" not in caplog.text


async def test_a_restart_looks_again(hass, hass_storage, lamps, at, problem) -> None:
    store(hass_storage, "plan", two())
    await at("2026-07-01 18:30")
    await begin(hass)
    await at("2026-07-01 18:31")
    assert not problem()
    await at("2026-07-01 18:36")
    assert problem()
