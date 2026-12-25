# Vacation Light

While you are away, your lamps behave as if somebody were at home. A Home
Assistant integration with a dashboard card.

![Lamps follow an invented person through the rooms of a home, from the evening until bedtime](docs/demo.gif)

- Light follows an invented person from room to room.
- It gets dimmer and warmer towards bedtime. If you like, a slow wave runs through
  the lamps.
- You see every evening in a simulator before a single lamp is switched.
- No internet, no account, no extra package.

Status: 0.1.0, an early version. It has played a whole evening with real lamps in
one home, but no vacation of several days yet.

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

![One evening in the timeline: when each lamp is on, how bright and in which color](docs/timeline.png)

## Installation

Tested with Home Assistant 2026.10.4 (player, permissions, storage) and
2026.12.3 (set up from scratch in Chrome, with invented homes and lamps).

1. Home Assistant 2026.11 or newer: Settings → Marketplace → "Add from link",
   enter `https://github.com/bmmmm/vacation-light` and install "Vacation Light".
   Older versions: the same address in [HACS](https://www.hacs.xyz/) under "Custom
   repositories" as "Integration", then download and restart. By hand: copy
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

How to draw your floor plan, what happens during the vacation and how to end it
when somebody comes home early: [docs/usage.md](docs/usage.md).

## Privacy

Real evenings are read only if you choose them, and they never leave the browser
window. What gets stored, who sees it and what a plan can tell about you:
[docs/privacy.md](docs/privacy.md).

## Development

No build step, tests with invented homes only: [docs/development.md](docs/development.md).

## License

GPL-3.0-or-later — see [LICENSE](LICENSE).
