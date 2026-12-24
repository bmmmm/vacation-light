# Vacation Light

A Home Assistant integration with a dashboard card. While you are away, your
lamps behave as if somebody were at home: light follows an invented person from
room to room, gets dimmer and warmer towards bedtime and, if you like, a slow
wave runs through the lamps. You see every evening in a simulator before a
single lamp is switched.

Status: 0.1.0, an early version. It has played a plan with real lamps in one home,
but no vacation of several days yet.

## How it works

1. **The card plans.** It calculates every evening of the vacation in your
   browser, down to the single command. What the simulator shows is what gets
   sent.
2. **The integration plays.** It gets the finished plan and sends each command
   when it is due. The browser can be closed. It continues after a restart and
   repeats commands that failed. It remembers which lamps are on because of the
   plan and turns them off in the end, even if they were gone in between.

The plan starts from an invented routine or, only if you choose it, from the
evenings your motion sensors have recorded. The invented routine is drawn at
random in your browser: when the evening starts and ends as you set up the card,
which rooms come after each other and how long somebody stays also when you change
the rooms. No home starts with an example that others know, and nothing about
yours is in this repository.

## Privacy

- The integration needs no internet, no account and no extra package.
- Real evenings are read only after you select them. They stay in the browser
  window and are gone when you leave the page. Home Assistant refuses to store
  them.
- A plan made from real evenings needs at least 40 % chance. At 40 % the whole
  evening moves by up to six minutes and every stay in a room gets a little
  longer or shorter, while the evening keeps its length. The numbers for this
  are drawn at random and forgotten with the page, so nobody can calculate the
  real times from the plan. A part of them stays the same for every night that
  follows the same evening: the average of many nights is off as well. Selecting
  the real evenings again draws new numbers. Somebody who collects several plans
  made from the same evenings, for example from old backups, gets closer to the
  real times with every plan.
- Such a plan still resembles your evenings: whoever reads it learns roughly when
  you come home and go to bed. More chance blurs more, the invented routine tells
  nothing about you.
- Until it is played, the plan is a file in Home Assistant's storage and
  therefore in its backups. Every night is deleted as soon as it is over, the
  rest when you end the vacation or remove the integration. Old backups keep
  what they had.
- Rooms, lamps and settings are stored as well and sent to administrators only.
  Everybody else who is logged in sees whether a vacation is running, its first
  and last evening and the button that ends it.
- No log line, state or event of this integration says when something will
  happen. The history of your lamps shows afterwards when they were on, as for
  every other lamp.
- Lamps that go through their maker's cloud are marked and start switched off:
  the maker sees every command. The same goes for lamps whose integration does
  not say how it reaches them.
- The files of the card can be read without a login, like those of every card.
  They hold program code only, nothing about your home. But the login page of
  Home Assistant loads them too: whoever can open it sees that this integration
  is installed, not whether a vacation is running.

## Installation

Tested with Home Assistant 2026.10.4 (player, permissions, storage) and
2026.12.3 (set up from scratch in Chrome, with invented homes and lamps).

1. With [HACS](https://www.hacs.xyz/): open the menu "Custom repositories", add
   `https://github.com/bmmmm/vacation-light` as "Integration", download "Vacation
   Light" and restart Home Assistant. Without HACS: copy
   `custom_components/vacation_light` to `custom_components` in the configuration
   directory of Home Assistant and restart.
2. Settings → Devices & services → Add integration → "Vacation Light".
3. Reload the page and add the card "Vacation Light" to a dashboard, best in a
   view of the type "Panel" (`type: custom:vacation-light-card`).
4. The card lists your areas with their lamps and motion sensors. Correct what
   it guessed and choose the rooms that can be seen from the street. "Apply"
   draws a floor plan from this, "Edit floor plan" above it makes it look like
   your home.

Lamps and sensors need an area in Home Assistant. Only administrators can set up
the card and start a vacation. Everybody who can log in may end it.

In the floor plan you move rooms, change their size, put windows, doors and the
entrance on their walls and move the lamps inside them. With the keyboard the
arrows move a room, with Shift they resize it; a window or door moves along its
wall and Delete removes it. Moving the entrance to another hall, or anywhere in a
home without one, lets every way lead through that room: a new routine is drawn
then, and real evenings have to be selected again. "Start over" in "Set up rooms
and lamps" discards the floor plan and the settings once you apply it. A vacation
that is running goes on.

## During the vacation

- Automations that switch the same lamps keep running and get in the way. Turn
  them off for that time.
- Only the lamps of the plan are touched. Those that are on when the vacation
  begins with its first command, but should not be, go off. So does a lamp that
  comes on by itself because it got its power back.
- A lamp that cannot be reached is caught up on as soon as it is back, also when
  it still has to go off after the vacation. A light group counts as reachable
  as long as one of its lamps is, so a missing member is not caught up on.
  Choose the lamps themselves instead of the group.
- After the vacation only lamps that the plan turned on get an off command.
- When Home Assistant restarts during the vacation, lamps of the plan that are on
  but should not be go off, also those that somebody turned on by hand.
- Disabling the integration turns the lamps off and keeps the plan. Removing it
  turns them off and deletes everything. Both ask every lamp only once: one that
  does not answer at that moment stays as it is.
- If two people change rooms or settings at the same time, the first one saved
  stays. Home Assistant refuses a change that is not based on what it has, also
  one that waited for the connection. The card then shows what is stored and asks
  to make the change again if it is missing.
- If Home Assistant cannot write the plan, for example because the disk is full,
  only its log says so.
- `binary_sensor` "Vacation" is on while a plan is there, so already before the
  first evening. `button` "End vacation" turns off what the plan has on and
  deletes it. For example, when somebody comes home early (the entity ids depend
  on the language of your Home Assistant). If you start the vacation days ahead,
  turn this automation on when you leave, or it ends the vacation the next time
  you come home:

  ```yaml
  triggers:
    - trigger: state
      entity_id: person.me
      to: home
  conditions:
    - condition: state
      entity_id: binary_sensor.vacation_light_vacation
      state: "on"
  actions:
    - action: button.press
      target:
        entity_id: button.vacation_light_end_vacation
  ```

- The number of nights is fixed at the start, 60 at most. To extend it, start
  again.

## Development

| Part | Files |
| --- | --- |
| Player, storage, permissions | `player.py`, `websocket.py`, `__init__.py` |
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
Chrome, `uv` and `npm`; exit code 2 means that this environment is broken, not the
card. `HOMES=tiny,odd` runs some of the homes, `STEPS=a,b,n` some of the steps. The
update from a version without the floor plan editor is tested only if `OLD` names a
copy of that version.

A plan is `{lamps: [entity_id], nights: [{date, commands}]}`. A command is
`[seconds after midnight, index of the lamp, transition, brightness, color]`,
with brightness 0 for off and a color that is kelvin, `[hue, saturation]` or
`null`.

The icon is drawn in `docs/icon.svg`;
`custom_components/vacation_light/brand/icon.png` is made from it, 256 pixels wide.

## License

GPL-3.0-or-later — see [LICENSE](LICENSE).
