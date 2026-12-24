"""This is a template for everybody: nothing in it may come from one particular home."""

from __future__ import annotations

import json
from pathlib import Path
import re

ROOT = Path(__file__).parents[1]
COMPONENT = ROOT / "custom_components" / "vacation_light"
# An entity id in the code of the integration would belong to somebody.
ENTITY = re.compile(
    r"""["'`](?:automation|binary_sensor|button|calendar|camera|climate|cover|device_tracker|event|fan|group|input_\w+|light|lock"""
    r"""|media_player|notify|number|person|remote|scene|script|select|sensor|siren|sun|switch|timer|todo|vacuum|weather|zone)\.[a-z0-9_]+["'`]"""
)
PRIVATE = re.compile(r"\b(?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2,3}\b|[\w.]+@[\w-]+\.\w+|/Users/|/home/\w|\bfd[0-9a-f]{2}:|eyJ[\w-]{20}")


def test_the_code_names_no_entity_and_no_address() -> None:
    files = [p for p in COMPONENT.rglob("*") if p.is_file() and p.suffix != ".png" and "__pycache__" not in p.parts]
    assert len(files) > 10
    for path in files:
        text = path.read_text()
        assert not ENTITY.findall(text), path
        assert not PRIVATE.findall(text), path


def test_the_checks_above_can_fail() -> None:
    assert ENTITY.search('id: "light.somebodys_lamp"') and ENTITY.search("'input_boolean.guests'") and PRIVATE.search("http://192.168.1.4") and PRIVATE.search("me@example.org") and PRIVATE.search("/Users/me")


def test_translations_match() -> None:
    def keys(value, path=""):
        return {path} if isinstance(value, str) else {k for name, v in value.items() for k in keys(v, f"{path}/{name}")}

    english, german = (keys(json.loads((COMPONENT / "translations" / f"{name}.json").read_text())) for name in ("en", "de"))
    assert english == german and len(english) == 4
