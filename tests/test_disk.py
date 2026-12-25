"""The files on a real disk: the other tests use a store that lives in memory and is never slow."""

from __future__ import annotations

import asyncio
import threading
from unittest.mock import patch

from conftest import begin, two
import pytest

from custom_components.vacation_light.const import DOMAIN
from homeassistant.helpers.storage import Store
from homeassistant.util.file import write_utf8_file_atomic

REAL = {name: Store.__dict__[name] for name in ("_async_load", "_async_write_data", "async_remove")}  # before they are mocked


@pytest.fixture
def disk(hass, tmp_path):
    """Return the folder of the files. Every write takes a while."""
    hass.config.config_dir = str(tmp_path)
    def write(*args, **kwargs) -> None:
        threading.Event().wait(0.1)
        write_utf8_file_atomic(*args, **kwargs)

    with patch.multiple(Store, **REAL), patch("homeassistant.helpers.storage.write_utf8_file_atomic", write):
        yield tmp_path / ".storage"


def files(disk) -> list[str]:
    return sorted(path.name for path in disk.glob(f"{DOMAIN}*"))


async def settle(hass) -> None:
    """Wait longer than a write takes; the clock of the tests stands still."""
    await hass.async_block_till_done()
    await hass.async_add_executor_job(threading.Event().wait, 0.3)


async def test_only_home_assistant_can_read_the_files(hass, disk, lamps, at) -> None:
    await at("2026-07-01 12:00")
    entry = await begin(hass)
    await entry.runtime_data.player.async_start(two())
    await entry.runtime_data.store.async_save({})
    await at("2026-07-01 18:00")
    await hass.async_block_till_done()
    assert files(disk) == [f"{DOMAIN}.lit", f"{DOMAIN}.plan", f"{DOMAIN}.setup"]
    assert {oct(path.stat().st_mode)[-3:] for path in disk.glob(f"{DOMAIN}*")} == {"600"}


async def test_a_stop_while_a_night_is_being_deleted(hass, disk, lamps, at) -> None:
    await at("2026-07-01 12:00")
    entry = await begin(hass)
    await entry.runtime_data.player.async_start(two())
    assert files(disk) == [f"{DOMAIN}.plan"]
    await at("2026-07-01 18:00")
    await at("2026-07-01 23:00")
    await at("2026-07-02 00:00")
    assert entry.runtime_data.player.status["nights"] == 1
    await entry.runtime_data.player.async_stop()
    await hass.async_block_till_done()
    assert files(disk) == []


@pytest.mark.parametrize("what", ["plan", "lit", "setup"])
async def test_removing_deletes_what_nobody_can_read_as_well(hass, disk, lamps, at, what, caplog) -> None:
    disk.mkdir()
    (disk / f"{DOMAIN}.{what}").write_text('{"data": {"lamps": ["light.desk"')
    (disk / "other.corrupt.1").write_text("{")
    await at("2026-07-01 12:00")
    entry = await begin(hass)
    assert [".corrupt." in name for name in files(disk)] == [True]
    await hass.config_entries.async_remove(entry.entry_id)
    await settle(hass)
    assert [path.name for path in disk.iterdir() if "corrupt" in path.name or DOMAIN in path.name] == ["other.corrupt.1"]
    assert "Could not parse JSON" in caplog.text
    caplog.clear()


async def test_removing_while_a_night_is_being_deleted(hass, disk, lamps, at) -> None:
    await at("2026-07-01 12:00")
    entry = await begin(hass)
    await entry.runtime_data.player.async_start(two())
    await at("2026-07-01 18:00")
    await at("2026-07-01 23:00")
    await at("2026-07-02 00:00")
    assert entry.runtime_data.player.status["nights"] == 1
    await hass.config_entries.async_remove(entry.entry_id)
    await settle(hass)
    assert files(disk) == []


async def test_removing_while_a_plan_is_being_stored(hass, disk, lamps, at) -> None:
    await at("2026-07-01 12:00")
    entry = await begin(hass)
    task = hass.async_create_task(entry.runtime_data.player.async_start(two()))
    await asyncio.sleep(0)
    await hass.config_entries.async_remove(entry.entry_id)
    await task
    await settle(hass)
    assert files(disk) == []
    await at("2026-07-01 18:00")
    assert lamps.take() == []
