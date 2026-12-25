# Development

| Part | Files |
| --- | --- |
| Player, storage, permissions | `player.py`, `websocket.py`, `__init__.py` |
| Lamps that do not follow the plan | `deviations.py` |
| Evenings and commands, without browser or Home Assistant | `www/engine.js`, `www/learner.js`, `www/setup.js` |
| What may be planned and what stays in the browser | `www/vacation.js` |
| Floor plan: windows, doors, entrance, size of rooms | `www/plan.js` |
| Saving, also with two windows or a lost connection | `www/keeper.js` |
| Card | `www/card.js`, `www/form.js`, `www/simulator.js`, `www/panel.js`, `www/dom.js`, `www/style.js` |
| Texts in English and German | `www/i18n.js`, `translations/` |

There is no build step. The tests use invented homes only. One of them fails if
the code of the integration names an entity or an address: neither can belong to
everybody.

| Tests | What they cover |
| --- | --- |
| `tests/rules.test.mjs` | everything that runs without a browser: evenings, learning, setup, floor plan, saving, limits, texts |
| `tests/test_vacation_light.py` | player, permissions and storage in a simulated Home Assistant |
| `tests/test_following.py` | lamps that do not follow the plan: the sensor, and what goes off when a night is over |
| `tests/test_disk.py` | the order of slow writes on a real disk |
| `tests/test_general.py` | nothing from one particular home, both translations complete |
| `tests/browser/run.sh` | the card in a real browser: an empty Home Assistant, several invented homes, from the first login to removing the integration |

```sh
node --test tests/*.test.mjs

uv venv --python 3.14
uv pip install -r tests/requirements.txt
uv run --no-project pytest

tests/browser/run.sh custom_components
```

The browser test installs Home Assistant into a cache directory and starts it on
this machine only, about four minutes per run once the cache is filled. It needs
Chrome, `uv` and `npm`, on Linux also `bwrap`, `ip` and the path of the browser in
`CHROME`; exit code 2 means that this environment is broken, not the
card. `HOMES=tiny,odd` runs some of the homes, `STEPS=a,b,n` some of the steps. The
update from a version without the floor plan editor is tested only if `OLD` names a
copy of that version.

A plan is `{lamps: [entity_id], nights: [{date, commands}]}`. A command is
`[seconds after midnight, index of the lamp, transition, brightness, color]`,
with brightness 0 for off and a color that is kelvin, `[hue, saturation]` or
`null`.

The icon is drawn in `docs/icon.svg`;
`custom_components/vacation_light/brand/icon.png` is made from it, 256 pixels wide.
`docs/demo.mjs` makes the pictures of the README from the real card and an invented
home.
