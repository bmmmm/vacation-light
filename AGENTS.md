# vacation-light — agent instructions

A Home Assistant integration with a dashboard card: while people are away, their
lamps follow an invented evening. For everybody, not for one home.

## Architecture

The card (`custom_components/vacation_light/www/`, plain JavaScript modules, no
build step) calculates the whole plan in the browser. The integration
(`player.py`) stores it and sends each command when it is due; it never plans or
learns. `websocket.py` decides who may ask for what. `docs/development.md` has a
table of all files.

## Build & test

- `node --test tests/*.test.mjs`
- `uv venv --python 3.14`, `uv pip install -r tests/requirements.txt`,
  `uv run --no-project pytest`
- `tests/browser/run.sh custom_components` after changes to the card: a real
  browser and a throwaway Home Assistant, about four minutes, not part of the CI
- The workflow `validate` runs hassfest and the HACS checks on GitHub.

## Conventions

- Nothing from a real home may get in here: no entity ids, areas, addresses,
  times or recorded evenings, neither in code nor in tests, texts or commits.
  Tests use invented homes. `tests/test_general.py` checks the code.
- Real evenings never leave the browser window. Home Assistant refuses to store
  them; keep both sides of that rule.
- No log line, state or event may say when something will happen.
- Every text people see is in `www/i18n.js` or `translations/`, in English and
  German, without gendered words for people.
- A change of the plan format needs both sides: `www/engine.js` and `player.py`.
- Code, comments and commits in English.
