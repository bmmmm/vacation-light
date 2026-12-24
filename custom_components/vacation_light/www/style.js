// Colors come from the theme of Home Assistant, except on the night panel.
export const STYLE = `
  :host {
    display: block; color-scheme: light dark;
    --fg: var(--primary-text-color, CanvasText);
    --soft: var(--secondary-text-color, color-mix(in srgb, CanvasText 66%, Canvas));
    --line: var(--divider-color, color-mix(in srgb, CanvasText 18%, Canvas));
    --tint: color-mix(in srgb, var(--fg) 7%, transparent);
    --act: var(--primary-color, #3f5bd8);
    --act-ink: var(--text-primary-color, #fff);
    --track: color-mix(in srgb, var(--fg) 24%, transparent);
    /* Blue hour: the plan and its score sit on one night-colored panel. */
    --night: #141a33;
    --floor: #1c2445;
    --wall: #45517f;
    --ink: #e4e9fb;
    --ink-soft: #a3aed4;
    --room-row: 19px;
    --lamp-row: 36px;
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  ha-card { display: block; padding: 16px; color: var(--fg); font-size: 14px; line-height: 1.4; }
  .app { container-type: inline-size; max-width: 1120px; margin: 0 auto; }
  button, select, input { font: inherit; color: inherit; }
  button, select, input[type=number], input[type=date] {
    min-height: 32px; padding: 4px 12px; border: 1px solid var(--line); border-radius: 8px; background: transparent;
  }
  select option { background: var(--card-background-color, Canvas); }
  button { cursor: pointer; }
  button:hover { background: var(--tint); }
  button:disabled { opacity: .5; cursor: default; }
  :focus-visible { outline: 2px solid var(--act); outline-offset: 2px; }

  .presets { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
  .presets button[aria-pressed=true] { background: var(--act); border-color: var(--act); color: var(--act-ink); }

  .night { padding: 16px; border-radius: 10px; background: var(--night); color: var(--ink); color-scheme: dark; }
  .night button, .night select, .night input[type=number] { border-color: var(--wall); }
  .night button:hover { background: var(--floor); }
  .night select option { background: var(--night); }
  .night :focus-visible { outline-color: var(--ink); }
  .now { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; margin-bottom: 10px; }
  .clock { font-size: 34px; line-height: 1; font-weight: 300; font-variant-numeric: tabular-nums; min-width: 2.7em; }
  .status { flex: 1; min-width: 12em; color: var(--ink-soft); }

  .plan { display: block; width: 100%; max-width: 760px; margin: 0 auto; height: auto; border-radius: 6px; user-select: none; -webkit-user-select: none; }
  .plan text { fill: var(--ink); font-size: 1.7px; paint-order: stroke; stroke: var(--night); stroke-width: .45px; stroke-linejoin: round; }
  .plan .room-name { font-size: 2px; font-weight: 600; }
  .plan .glows { isolation: isolate; }
  .plan .glows > * { mix-blend-mode: screen; }
  .plan .wall { fill: none; stroke: var(--wall); stroke-width: .35; }
  .plan.arrange { touch-action: none; }
  .plan.arrange .room { cursor: move; }
  .plan.arrange .wall { stroke: var(--ink); stroke-dasharray: 1 .7; }
  .plan .room:focus-visible { outline: none; }
  .plan .room:focus-visible .wall { stroke: var(--ink); stroke-width: .7; }
  .plan .walker circle { fill: var(--ink); stroke: var(--night); stroke-width: .5; }
  .plan .trail line { stroke: var(--ink); stroke-width: .3; stroke-linecap: round; }
  .plan .street { fill: var(--ink-soft); }
  .plan .beam { pointer-events: none; }
  .plan.arrange .walker, .plan.arrange .trail { pointer-events: none; }
  .plan.arrange .room.selected .wall { stroke-width: .7; }
  .plan.arrange .opening { cursor: grab; }
  .plan .opening:focus { outline: none; }
  .plan .opening.selected .ring, .plan .opening:focus-visible .ring { stroke: var(--ink); stroke-width: .35; }
  .plan .size { cursor: nwse-resize; }
  .tools { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; margin-top: 8px; font-size: 13px; color: var(--ink-soft); }
  .tools button { color: var(--ink); }
  .caption { margin: 6px 0 12px; font-size: 12px; color: var(--ink-soft); }

  .transport { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; margin-bottom: 14px; }
  .transport .play { min-width: 104px; background: var(--ink); border-color: var(--ink); color: var(--night); font-weight: 600; }
  .transport .play:hover { background: #fff; }
  .transport label { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-soft); }
  .transport select, .transport input { color: var(--ink); }
  .transport input[type=number] { width: 72px; }

  .score { display: grid; grid-template-columns: 158px minmax(0, 1fr) 62px; column-gap: 10px; }
  .score .axis-gap { height: 20px; font-size: 12px; color: var(--ink-soft); }
  .score .rates { text-align: right; font-variant-numeric: tabular-nums; }
  .row-room { height: var(--room-row); font-size: 12px; color: var(--ink-soft); display: flex; align-items: end; white-space: nowrap; }
  .row-room .long { overflow: hidden; text-overflow: ellipsis; }
  .row-lamp { height: var(--lamp-row); display: flex; flex-direction: column; justify-content: center; line-height: 1.2; min-width: 0; }
  .row-lamp label { display: flex; align-items: center; gap: 6px; cursor: pointer; min-width: 0; }
  .row-lamp label span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row-lamp input { margin: 0; accent-color: var(--ink); flex: none; }
  .row-lamp small { font-size: 12px; color: var(--ink-soft); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .names .row-lamp small { padding-left: 19px; }
  .row-lamp.off label span { opacity: .55; }
  .track { position: relative; cursor: ew-resize; touch-action: pan-y; }
  .track canvas { display: block; width: 100%; }
  .head { position: absolute; top: 18px; bottom: 0; width: 2px; margin-left: -1px; background: var(--ink); pointer-events: none; }
  .total { margin: 10px 0 0; font-size: 13px; color: var(--ink-soft); }

  .layers { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 26px; margin-top: 22px; }
  .layers h2 { margin: 0; font-size: 17px; font-weight: 600; }
  .layers p { margin: 2px 0 12px; font-size: 13px; color: var(--soft); min-height: 2.8em; }
  .field { margin-bottom: 11px; }
  .field > label, .field > .label { display: flex; justify-content: space-between; gap: 8px; font-size: 13px; }
  .field output { font-variant-numeric: tabular-nums; color: var(--soft); white-space: nowrap; }
  .field input[type=range] { display: block; width: 100%; height: 24px; margin: 0; appearance: none; -webkit-appearance: none; background: transparent; cursor: pointer; }
  .field input[type=range]::-webkit-slider-runnable-track { height: 4px; border-radius: 2px; background: linear-gradient(90deg, var(--act) var(--fill), var(--track) var(--fill)); }
  .field input[type=range]::-moz-range-track { height: 4px; border-radius: 2px; background: linear-gradient(90deg, var(--act) var(--fill), var(--track) var(--fill)); }
  .field input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; width: 16px; height: 16px; margin-top: -6px; border-radius: 50%; background: var(--act); }
  .field input[type=range]::-moz-range-thumb { width: 16px; height: 16px; border: 0; border-radius: 50%; background: var(--act); }
  .field input:disabled { opacity: .4; cursor: default; }
  .field.main > label { font-weight: 600; }
  .field.main { padding-bottom: 8px; border-bottom: 1px solid var(--line); }
  .choices { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 5px; }
  .choices button { min-height: 28px; padding: 2px 9px; font-size: 13px; }
  .choices button[aria-pressed=true] { background: var(--tint); border-color: var(--fg); }
  .swatch { display: inline-block; width: 26px; height: 10px; margin-right: 6px; border-radius: 3px; vertical-align: 0; }
  .evening { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 26px; margin-top: 14px; padding-top: 16px; border-top: 1px solid var(--line); }

  .vacation:not(:only-child) { margin-top: 22px; }
  .vacation h2, .setup h2 { margin: 0 0 8px; font-size: 17px; font-weight: 600; }
  .vacation p, .setup p { max-width: 75ch; margin: 6px 0; font-size: 13px; color: var(--soft); }
  .vacation p.stop, .problem { color: var(--error-color, #c62828); }
  .vacation .actions label { display: inline-flex; align-items: center; gap: 6px; color: var(--soft); }
  .vacation input { color: var(--fg); }
  .strong { background: var(--act); border-color: var(--act); color: var(--act-ink); }
  .strong:hover { background: color-mix(in srgb, var(--act) 88%, var(--fg)); }

  .areas { display: grid; grid-template-columns: minmax(9em, 1fr) auto auto auto; column-gap: 22px; }
  .area { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: center; row-gap: 6px; padding: 10px 0; border-top: 1px solid var(--line); }
  .area label { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; }
  .area label.name { font-size: 14px; font-weight: 600; }
  .area label.choice { justify-content: space-between; }
  .area input { margin: 0; accent-color: var(--act); }
  .area small { grid-column: 1 / -1; font-size: 12px; color: var(--soft); }
  .area.off > :not(.name) { opacity: .45; }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 8px; }

  @container (max-width: 620px) {
    .night { padding: 12px; }
    .plan .room-name { font-size: 3.4px; transform: translateY(1px); }
    .plan .lamp-name { display: none; }
    .plan .street { font-size: 3px; }
    .row-room .facing { display: none; }
    .score { grid-template-columns: 112px minmax(0, 1fr) 46px; column-gap: 8px; }
    .layers, .evening { grid-template-columns: minmax(0, 1fr); gap: 20px; }
    .evening { gap: 0; }
    .layers p { min-height: 0; }
    .areas { grid-template-columns: minmax(0, 1fr); }
  }
`;
