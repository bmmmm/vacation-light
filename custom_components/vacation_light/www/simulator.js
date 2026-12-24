// The simulator: one evening in the plan and in the timeline, the controls, and the vacation.
// Real evenings live in "home.recorded" only and disappear with this view.
import { el } from './dom.js';
import { Engine } from './engine.js';
import { Learner } from './learner.js';
import { vacationPanel } from './panel.js';
import { draft, follows, keepable, obstacles, secretChance } from './vacation.js';

const NS = 'http://www.w3.org/2000/svg';

const template = t => `
  <ha-card><div class="app">
    <p class="problem" id="problem" role="alert" hidden></p>
    <div class="presets" id="presets" role="group" aria-label="${t('profile')}"></div>
    <section class="night" aria-label="${t('stage')}">
      <div class="now">
        <div class="clock" id="clock"></div>
        <div class="status" id="status"></div>
        <button type="button" id="arrange" aria-pressed="false"></button>
      </div>
      <svg class="plan" id="plan" role="group" aria-label="${t('plan')}"></svg>
      <p class="caption" id="caption"></p>
      <div class="transport">
        <button type="button" class="play" id="play">${t('play')}</button>
        <label>${t('speed')}
          <select id="speed">
            <option value="1">${t('real_time')}</option>
            <option value="10">${t('s_per_s', { n: 10 })}</option>
            <option value="60">${t('min_per_s', { n: 1 })}</option>
            <option value="300" selected>${t('min_per_s', { n: 5 })}</option>
            <option value="900">${t('min_per_s', { n: 15 })}</option>
          </select>
        </label>
        <label>${t('zoom')}
          <select id="zoom">
            <option value="0" selected>${t('whole')}</option>
            <option value="7200">${t('hours', { n: 2 })}</option>
            <option value="1200">${t('mins', { n: 20 })}</option>
          </select>
        </label>
        <label id="source-box">${t('source')}
          <select id="source">
            <option value="invented">${t('invented')}</option>
            <option value="recorded">${t('recorded')}</option>
          </select>
        </label>
        <label>${t('seed')} <input type="number" id="seed" min="1" max="9999" step="1"></label>
        <button type="button" id="next-evening">${t('another')}</button>
      </div>
      <p class="caption" id="source-note" role="status" hidden></p>
      <div class="score">
        <div class="names" id="names"></div>
        <div class="track" id="track" role="slider" tabindex="0" aria-label="${t('time')}">
          <canvas id="canvas"></canvas>
          <div class="head" id="head"></div>
        </div>
        <div class="rates" id="rates"></div>
      </div>
      <p class="total" id="total"></p>
    </section>

    <section class="layers" id="layers" aria-label="${t('mix')}"></section>
    <section class="evening" id="evening" aria-label="${t('evening')}"></section>
    <div class="actions" id="setup-again"><button type="button" id="edit">${t('setup')}</button></div>
  </div></ha-card>`;

// card: { hass, t, language, routes, chosen, save(setup), edit() }; hass is always the current one.
export function simulator(root, card, setup, status) {
  const { t, language } = card;
  root.append(document.createRange().createContextualFragment(template(t)));
  const $ = id => root.getElementById(id);
  const num = (x, n = 0) => x.toLocaleString(language, { maximumFractionDigits: n });
  const percent = x => t('percent', { n: num(x) }), pct = x => percent(x * 100);
  const time = m => Engine.clock(m * 60);
  const minutes = m => m < 1 ? `${num(m * 60)} s` : `${num(m, 1)} min`;

  const { home, params } = structuredClone(setup);
  let result, now = 0, playing = false, arranging = false, closed = false;
  let shown = []; // smoothed on-screen state per lamp
  const isOffline = lamp => ['unavailable', undefined].includes(card.hass.states[lamp.entity_id]?.state);
  const names = ids => ids.map(id => roomOf(id).name).join(', ');

  const PERIODS = [0.5, 1, 2, 3, 5, 8, 12, 20, 30, 45, 60];
  const LAYERS = [
    { key: 'motion', fields: [
      { key: 'amount', min: 0, max: 1, step: 0.05, fmt: pct, main: true, hint: 'motion_amount_hint' },
      { key: 'detours', min: 0, max: 6, step: 0.5, fmt: x => home.recorded ? t('from_recording') : num(x, 1), off: () => !!home.recorded },
      { key: 'lag', min: 0, max: 20, step: 1, fmt: minutes },
      { key: 'fade', min: 1, max: 120, step: 1, fmt: x => `${num(x)} s` },
      { key: 'random', min: 0, max: 1, step: 0.05, fmt: pct, hint: 'random_hint' },
    ] },
    { key: 'dim', fields: [
      { key: 'amount', min: 0, max: 1, step: 0.05, fmt: pct, main: true, hint: 'dim_amount_hint' },
      { key: 'from', label: 'dim_from', min: 960, max: 1380, step: 15, fmt: time },
      { key: 'b0', min: 5, max: 100, step: 5, fmt: percent },
      { key: 'b1', min: 1, max: 100, step: 1, fmt: percent },
      { key: 'k0', min: 2000, max: 6500, step: 100, fmt: x => `${x} K` },
      { key: 'k1', min: 2000, max: 6500, step: 100, fmt: x => `${x} K` },
    ] },
    { key: 'wave', fields: [
      { key: 'amount', min: 0, max: 1, step: 0.05, fmt: pct, main: true },
      { key: 'period', list: PERIODS, fmt: minutes },
      { key: 'shift', min: 0, max: 0.5, step: 0.01, fmt: x => t('of_wave', { n: num(x * 100) }), hint: 'shift_hint' },
      { key: 'target', choices: ['both', 'brightness', 'color'] },
      { key: 'palette', choices: Object.keys(Engine.PALETTES), swatch: true },
    ] },
  ];
  const EVENING = [
    { key: 'start', min: 900, max: 1200, step: 15, fmt: time, hint: 'start_hint' },
    { key: 'bed', min: 1260, max: 1560, step: 15, fmt: x => follows(home, params) ? t('from_recording') : time(x), off: () => follows(home, params) },
    { key: 'min_gap', min: 1, max: 60, step: 1, fmt: x => `${num(x)} s`, hint: 'min_gap_hint' },
  ];
  const PRESETS = { mixed: [1, 1, 0.35], only_motion: [1, 0, 0], only_dim: [0, 1, 0], only_wave: [0, 0, 1] };

  /* ---------- controls ---------- */
  const syncers = [];
  function field(f, get, set) {
    const id = `f-${f.id}`, label = t(f.label || f.key), hint = f.hint ? t(f.hint) : '';
    if (f.choices) {
      const box = el('div', { className: 'choices' });
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', label);
      for (const value of f.choices) {
        const b = el('button', { type: 'button', onclick: () => { set(value); update(); } });
        if (f.swatch) {
          const p = Engine.PALETTES[value], css = hs => `rgb(${Engine.hsToRgb(hs).map(Math.round)})`;
          const s = el('span', { className: 'swatch' });
          s.style.background = `linear-gradient(90deg, ${css(p.a)}, ${css(p.b)})`;
          b.append(s);
        }
        b.append(t(value));
        box.append(b);
        syncers.push(() => b.setAttribute('aria-pressed', get() === value));
      }
      return el('div', { className: 'field' }, el('div', { className: 'label', textContent: label }), box);
    }
    const range = f.list ? { min: 0, max: f.list.length - 1, step: 1 } : f;
    const input = el('input', { type: 'range', id, min: range.min, max: range.max, step: range.step, title: hint });
    const out = el('output');
    out.setAttribute('for', id);
    input.oninput = () => { set(f.list ? f.list[+input.value] : +input.value); update(); };
    syncers.push(() => {
      const v = get();
      input.value = f.list ? f.list.reduce((best, x, i) => Math.abs(x - v) < Math.abs(f.list[best] - v) ? i : best, 0) : v;
      input.style.setProperty('--fill', `${(input.value - range.min) / (range.max - range.min) * 100}%`);
      out.textContent = f.fmt(v);
      input.setAttribute('aria-valuetext', f.fmt(v));
      input.disabled = !!f.off?.();
    });
    return el('div', { className: 'field' + (f.main ? ' main' : '') }, el('label', { htmlFor: id, title: hint }, label, out), input);
  }
  function buildControls() {
    for (const layer of LAYERS) {
      const box = el('div', { role: 'group', ariaLabel: t(layer.key) }, el('h2', { textContent: t(layer.key) }), el('p', { textContent: t(`${layer.key}_text`) }));
      for (const f of layer.fields) box.append(field({ ...f, id: `${layer.key}-${f.key}` }, () => params[layer.key][f.key], v => { params[layer.key][f.key] = v; }));
      if (layer.key === 'motion') box.append(el('p', { id: 'motion-source' }));
      if (layer.key === 'wave') box.append(el('p', { id: 'wave-pace' }));
      $('layers').append(box);
    }
    for (const f of EVENING) $('evening').append(field({ ...f, id: f.key }, () => params[f.key], v => { params[f.key] = v; }));
    for (const [name, amounts] of Object.entries(PRESETS)) {
      const b = el('button', { type: 'button', textContent: t(name), onclick: () => {
        LAYERS.forEach((l, i) => { params[l.key].amount = amounts[i]; });
        update();
      } });
      syncers.push(() => b.setAttribute('aria-pressed', LAYERS.every((l, i) => params[l.key].amount === amounts[i])));
      $('presets').append(b);
    }
  }

  /* ---------- plan ---------- */
  const bounds = () => arranging ? { w: home.floor.w + 24, h: home.floor.h + 18 } : home.floor;
  let planParts;
  function svg(tag, attrs = {}, ...kids) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    n.append(...kids);
    return n;
  }
  function buildPlan() {
    const plan = $('plan'), { w, h } = bounds();
    const street = home.rooms.some(r => r.window) ? 10 : 0.5;
    plan.setAttribute('viewBox', `${-street} -0.5 ${w + 0.5 + street} ${h + 1}`);
    const defs = svg('defs'), rooms = svg('g'), lamps = [], windows = [];
    for (const r of home.rooms) {
      defs.append(svg('clipPath', { id: `clip-${r.id}` }, svg('rect', { width: r.w, height: r.h, rx: 0.8 })));
      const glows = svg('g', { class: 'glows', 'clip-path': `url(#clip-${r.id})` });
      const g = svg('g', { class: 'room', 'data-room': r.id, transform: `translate(${r.x} ${r.y})` },
        svg('rect', { width: r.w, height: r.h, rx: 0.8, fill: 'var(--floor)' }), glows,
        svg('rect', { class: 'wall', width: r.w, height: r.h, rx: 0.8 }));
      const marks = svg('g');
      home.lamps.forEach((l, i) => {
        if (l.room !== r.id) return;
        const stops = [[0, 1], [0.12, 0.88], [0.4, 0.45], [0.72, 0.14], [1, 0]].map(([o, a]) => svg('stop', { offset: o, 'stop-opacity': a }));
        defs.append(svg('radialGradient', { id: `glow-${i}` }, ...stops));
        const [rx, ry] = l.shape === 'strip' ? [30, 19] : l.shape === 'bar' ? [17, 27] : [24, 24];
        const wash = svg('rect', { width: r.w, height: r.h });
        const glow = svg('ellipse', { cx: l.x, cy: l.y, rx, ry, fill: `url(#glow-${i})` });
        glows.append(wash, glow);
        const [bw, bh] = l.shape === 'strip' ? [15, 1] : l.shape === 'bar' ? [1, 11] : [2, 2];
        const body = svg('rect', { x: l.x - bw / 2, y: l.y - bh / 2, width: bw, height: bh, rx: Math.min(bw, bh) / 2, stroke: 'var(--ink-soft)', 'stroke-width': 0.22 });
        const side = l.x > r.w * 0.8 ? 'end' : 'middle';
        const name = svg('text', { class: 'lamp-name', x: side === 'end' ? l.x + bw / 2 : l.x, y: l.y + bh / 2 + 2.3, 'text-anchor': side });
        name.textContent = l.name;
        marks.append(svg('g', { 'data-lamp': i }, svg('rect', { x: l.x - bw / 2 - 1.5, y: l.y - bh / 2 - 1.5, width: bw + 3, height: bh + 3, fill: 'transparent' }), body, name));
        lamps[i] = { wash, glow, stops, body };
      });
      const title = svg('text', { class: 'room-name', x: 1.5, y: 3.4 });
      title.textContent = r.name;
      g.append(marks, title);
      if (r.window) { // light falls out to the left, towards the street
        const [top, end] = [r.h * 0.28, r.h * 0.72], stops = [0.6, 0].map((a, i) => svg('stop', { offset: i, 'stop-opacity': a }));
        defs.append(svg('linearGradient', { id: `out-${r.id}`, x1: 1, x2: 0 }, ...stops));
        const beam = svg('polygon', { points: `-0.4,${top} -0.4,${end} -8.5,${end + 5} -8.5,${top - 5}`, fill: `url(#out-${r.id})` });
        const pane = svg('rect', { x: -0.6, y: top, width: 1.2, height: end - top, rx: 0.3, stroke: 'var(--ink-soft)', 'stroke-width': 0.22 });
        g.append(beam, pane);
        windows.push({ room: r.id, stops, beam, pane });
      }
      if (r.door) {
        const label = svg('text', { class: 'lamp-name', x: r.w / 2, y: r.h - 1.6, 'text-anchor': 'middle' });
        label.textContent = t('entrance');
        g.append(svg('rect', { x: r.w / 2 - 3.5, y: r.h - 0.4, width: 7, height: 0.8, rx: 0.3, fill: 'var(--ink-soft)' }), label);
      }
      if (arranging) { g.setAttribute('tabindex', 0); g.setAttribute('role', 'button'); g.setAttribute('aria-label', t('move_room', { room: r.name })); }
      rooms.append(g);
    }
    const trail = svg('g', { class: 'trail' }), walker = svg('g', { class: 'walker' }, svg('circle', { r: 1.25 }));
    const side = svg('text', { class: 'street', 'text-anchor': 'middle', transform: `translate(-5.5 ${h / 2}) rotate(-90)` });
    side.textContent = street > 1 ? t('street') : '';
    plan.replaceChildren(defs, side, rooms, trail, walker);
    plan.classList.toggle('arrange', arranging);
    planParts = { lamps, windows, trail, walker };
  }
  const roomOf = id => home.rooms.find(r => r.id === id);
  const spotOf = id => { const r = roomOf(id); return [r.x + r.spot[0], r.y + r.spot[1]]; };
  function visitIndex(t) {
    const v = result.path.visits;
    if (t >= result.path.bed) return -1;
    const i = v.findIndex(x => t < x.to);
    return i >= 0 && t >= v[i].from ? i : -1; // recorded evenings have gaps
  }
  function walkerAt(t) {
    const v = result.path.visits, i = visitIndex(t);
    if (i < 0) return null;
    const here = spotOf(v[i].room);
    if (result.path.recorded || v[i].room !== home.hub || i === 0 || i === v.length - 1) return here;
    const x = (t - v[i].from) / (v[i].to - v[i].from);
    const [a, b, y] = x < 0.5 ? [spotOf(v[i - 1].room), here, x * 2] : [here, spotOf(v[i + 1].room), x * 2 - 1];
    return [a[0] + (b[0] - a[0]) * y, a[1] + (b[1] - a[1]) * y];
  }
  let walkerShown = null;
  function drawPlan(blend) {
    result.lamps.forEach(({ cmds }, i) => {
      const s = Engine.stateAt(cmds, now), goal = s.on ? [s.b, ...s.rgb] : [0, ...(shown[i] ? shown[i].slice(1) : [255, 200, 150])];
      shown[i] = shown[i] && shown[i][0] > 0.5 ? shown[i].map((v, j) => v + (goal[j] - v) * blend) : [(shown[i]?.[0] || 0) * (1 - blend) + goal[0] * blend, ...goal.slice(1)];
      const level = Math.pow(shown[i][0] / 100, 0.6), part = planParts.lamps[i];
      const css = `rgb(${shown[i].slice(1).map(Math.round)})`;
      for (const stop of part.stops) stop.setAttribute('stop-color', css);
      part.glow.setAttribute('opacity', level.toFixed(3));
      part.wash.setAttribute('fill', css);
      part.wash.setAttribute('opacity', (level * 0.3).toFixed(3));
      const lit = shown[i][0] > 0.5;
      part.body.setAttribute('fill', lit ? `color-mix(in srgb, ${css} ${Math.round(100 - level * 75)}%, white)` : 'var(--night)');
      part.body.setAttribute('stroke', lit ? css : 'var(--ink-soft)');
    });
    for (const { room, stops, beam, pane } of planParts.windows) { // the window mixes the lamps of its room
      const lit = shown.filter((s, i) => home.lamps[i].room === room), sum = lit.reduce((n, s) => n + s[0], 0);
      const css = sum > 0.5 ? `rgb(${[1, 2, 3].map(c => Math.round(lit.reduce((n, s) => n + s[c] * s[0], 0) / sum))})` : 'var(--night)';
      for (const stop of stops) stop.setAttribute('stop-color', css);
      beam.setAttribute('opacity', Math.pow(Math.min(100, sum) / 100, 0.6).toFixed(3));
      pane.setAttribute('fill', css);
    }
    const pos = params.motion.amount > 0 ? walkerAt(now) : null;
    planParts.walker.style.display = pos ? '' : 'none';
    planParts.trail.style.display = pos ? '' : 'none';
    if (!pos) { walkerShown = null; return; }
    walkerShown = walkerShown ? walkerShown.map((v, j) => v + (pos[j] - v) * Math.min(1, blend * 1.2)) : pos;
    planParts.walker.setAttribute('transform', `translate(${walkerShown[0].toFixed(2)} ${walkerShown[1].toFixed(2)})`);
    const i = visitIndex(now), lines = [];
    for (let j = Math.max(1, i - 5); j <= i; j++) {
      const [a, b] = [result.path.visits[j - 1].room, result.path.visits[j].room].map(spotOf);
      lines.push(svg('line', { x1: a[0], y1: a[1], x2: b[0], y2: b[1], opacity: (0.6 * (1 - (i - j) / 6)).toFixed(2) }));
    }
    planParts.trail.replaceChildren(...lines);
  }

  /* ---------- arranging ---------- */
  function moveRoom(room, x, y) {
    room.x = Math.round(Math.min(bounds().w - room.w, Math.max(0, x)));
    room.y = Math.round(Math.min(bounds().h - room.h, Math.max(0, y)));
  }
  function planPoint(e) {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform($('plan').getScreenCTM().inverse());
    return [p.x, p.y];
  }
  // Cut the plan to its rooms again after they were moved.
  function trim() {
    const { rooms } = home, x = Math.min(...rooms.map(r => r.x)), y = Math.min(...rooms.map(r => r.y));
    for (const r of rooms) { r.x -= x; r.y -= y; }
    home.floor = { w: Math.max(...rooms.map(r => r.x + r.w)), h: Math.max(...rooms.map(r => r.y + r.h)) };
  }
  let drag = null;
  $('plan').addEventListener('pointerdown', e => {
    const g = arranging && e.target.closest('[data-room]');
    if (!g) return;
    const room = roomOf(g.dataset.room), lampNode = e.target.closest('[data-lamp]');
    const what = lampNode ? home.lamps[+lampNode.dataset.lamp] : room;
    const [px, py] = planPoint(e);
    drag = { room, lamp: lampNode ? what : null, dx: what.x - px, dy: what.y - py };
    $('plan').setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  $('plan').addEventListener('pointermove', e => {
    if (!drag) return;
    const [px, py] = planPoint(e), x = px + drag.dx, y = py + drag.dy;
    if (drag.lamp) {
      drag.lamp.x = Math.round(Math.min(drag.room.w - 1, Math.max(1, x)) * 2) / 2;
      drag.lamp.y = Math.round(Math.min(drag.room.h - 1, Math.max(1, y)) * 2) / 2;
    } else moveRoom(drag.room, x, y);
    buildPlan(); drawPlan(1);
  });
  for (const type of ['pointerup', 'pointercancel']) $('plan').addEventListener(type, () => { if (drag) { drag = null; update(); } });
  $('plan').addEventListener('keydown', e => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    const g = arranging && e.target.closest('[data-room]');
    if (!g || !step) return;
    e.preventDefault();
    const room = roomOf(g.dataset.room);
    moveRoom(room, room.x + step[0], room.y + step[1]);
    buildPlan(); update();
    $('plan').querySelector(`[data-room="${room.id}"]`).focus();
  });
  function setArranging(on) {
    arranging = on;
    $('arrange').textContent = t(on ? 'moved' : 'move');
    $('arrange').setAttribute('aria-pressed', on);
    $('caption').textContent = t(on ? 'move_hint' : home.rooms.some(r => r.window) ? 'caption_street' : 'caption');
    if (!on) trim();
    buildPlan(); drawPlan(1);
  }

  /* ---------- score ---------- */
  const AXIS = 20;
  let rows = [], rateCells = [], valueCells = [];
  function buildScore() {
    const names = $('names'), rates = $('rates');
    names.replaceChildren(el('div', { className: 'axis-gap' }));
    rates.replaceChildren(el('div', { className: 'axis-gap', textContent: t('rate'), title: t('rate_hint') }));
    rows = []; rateCells = []; valueCells = [];
    for (const r of home.rooms) {
      rows.push({ room: r.id });
      const group = el('div', { role: 'group', ariaLabel: r.name }, el('div', { className: 'row-room' }, r.name, ...(r.window ? [el('span', { className: 'facing', textContent: `\u00a0${t('facing')}` })] : [])));
      names.append(group);
      rates.append(el('div', { className: 'row-room' }));
      home.lamps.forEach((l, i) => {
        if (l.room !== r.id) return;
        rows.push({ lamp: i });
        const box = el('input', { type: 'checkbox', checked: !l.muted, onchange: () => { l.muted = !box.checked || undefined; update(); } });
        valueCells[i] = el('small');
        const row = el('div', { className: 'row-lamp', title: l.entity_id }, el('label', {}, box, el('span', { textContent: l.name })), valueCells[i]);
        row.classList.toggle('off', !!l.muted);
        group.append(row);
        rateCells[i] = [el('span'), el('small')];
        rates.append(el('div', { className: 'row-lamp' }, ...rateCells[i]));
      });
    }
  }
  let scrub = null; // the window stays put while the pointer drags through it
  function view() {
    if (scrub) return scrub;
    const span = +$('zoom').value, full = result.to - result.from;
    if (!span || span >= full) return [result.from, result.to];
    const a = Math.min(result.to - span, Math.max(result.from, now - span * 0.35));
    return [a, a + span];
  }
  let scoreKey = '';
  function drawScore() {
    const canvas = $('canvas'), css = getComputedStyle(root.host);
    const px = name => parseFloat(css.getPropertyValue(name)), col = name => css.getPropertyValue(name).trim();
    const roomH = px('--room-row'), lampH = px('--lamp-row');
    const width = $('track').clientWidth, height = AXIS + rows.reduce((h, r) => h + (r.room ? roomH : lampH), 0);
    const [a, b] = view(), ratio = window.devicePixelRatio || 1;
    $('head').style.left = `${(now - a) / (b - a) * width}px`;
    const key = [width, ratio, a, b, result.stamp].join();
    if (key === scoreKey || !width) return;
    scoreKey = key;
    canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    canvas.style.height = `${height}px`;
    const c = canvas.getContext('2d');
    c.scale(ratio, ratio);
    const x = t => (t - a) / (b - a) * width;

    const step = [300, 900, 1800, 3600, 7200].find(s => s / (b - a) * width > 46) || 7200;
    c.font = `12px ${css.fontFamily}`;
    c.textAlign = 'center';
    for (let t = Math.ceil(a / step) * step; t <= b; t += step) {
      c.fillStyle = col('--floor'); c.fillRect(x(t), AXIS - 2, 1, height);
      c.fillStyle = col('--ink-soft');
      if (x(t) > 16 && x(t) < width - 16) c.fillText(Engine.clock(t), x(t), 12);
    }

    let y = AXIS;
    const roomY = {};
    for (const r of rows) {
      if (r.room) { roomY[r.room] = y + roomH - 6; y += roomH; continue; }
      const { cmds } = result.lamps[r.lamp], base = y + lampH - 3, tall = lampH - 6;
      c.fillStyle = col('--floor'); c.fillRect(0, base, width, 1);
      const dx = 1 / ratio, dt = (b - a) / width * dx;
      for (let i = 0; i < width * ratio; i++) {
        let hi = 0, lo = 100, rgb = null;
        for (let j = 0; j < 5; j++) { // like a waveform: solid up to the lowest, pale up to the highest value
          const s = Engine.stateAt(cmds, a + dt * (i + j / 5));
          if (s.b > hi) { hi = s.b; rgb = s.rgb; }
          lo = Math.min(lo, s.b);
        }
        if (!rgb) continue;
        c.fillStyle = `rgb(${rgb.map(Math.round)})`;
        c.globalAlpha = 0.42; c.fillRect(i * dx, base - hi / 100 * tall, dx, hi / 100 * tall);
        c.globalAlpha = 1; c.fillRect(i * dx, base - lo / 100 * tall, dx, lo / 100 * tall);
      }
      y += lampH;
    }
    if (params.motion.amount > 0) { // the way through the flat, threaded through the lamp rows
      c.fillStyle = col('--ink');
      result.path.visits.forEach((v, i, all) => {
        if (v.to < a || v.from > b) return;
        c.globalAlpha = 1; c.fillRect(x(v.from), roomY[v.room], Math.max(1, x(v.to) - x(v.from)), 3);
        if (!i) return;
        const [p, q] = [roomY[all[i - 1].room], roomY[v.room]];
        c.globalAlpha = 0.45; c.fillRect(x(v.from), Math.min(p, q), 1, Math.abs(p - q) + 3);
      });
      c.globalAlpha = 1;
    }
  }

  /* ---------- text ---------- */
  function describe() {
    $('clock').textContent = Engine.clock(now);
    const { path } = result, i = visitIndex(now);
    let text;
    if (params.motion.amount === 0) text = t(now < params.bed * 60 ? 'all_on' : 'all_off');
    else if (i >= 0) {
      const v = path.visits[i], m = Math.floor((now - v.from) / 60);
      text = t(m < 1 ? 'just_arrived' : 'since', { room: roomOf(v.room).name, n: num(m) });
    } else text = t(now < path.arrive ? 'not_yet' : now >= path.bed ? 'all_off' : 'nobody');
    if ($('status').textContent !== text) $('status').textContent = text;
    result.lamps.forEach(({ lamp, cmds, peak }, j) => {
      const s = Engine.stateAt(cmds, now);
      valueCells[j].textContent = lamp.muted ? t('muted') : !s.on ? t(isOffline(lamp) ? 'off_offline' : 'off')
        : `${percent(Math.max(1, s.b))}${s.k ? `, ${Math.round(s.k / 10) * 10} K` : s.hs ? `, ${t('colored')}` : ''}`;
      rateCells[j][0].textContent = num(Engine.rateAt(cmds, now));
      rateCells[j][1].textContent = t('peak', { n: num(peak) });
    });
    $('track').setAttribute('aria-valuemin', result.from);
    $('track').setAttribute('aria-valuemax', result.to);
    $('track').setAttribute('aria-valuenow', Math.round(now));
    $('track').setAttribute('aria-valuetext', `${Engine.clock(now)}, ${text}`);
  }
  function describeTotals() {
    const on = result.lamps.filter(l => !l.lamp.muted);
    const top = on.reduce((a, l) => l.peak > (a?.peak || 0) ? l : a, null);
    const steps = on.filter(l => !l.lamp.transition).length;
    const lit = Math.round(result.seen / 60);
    $('motion-source').textContent = !home.recorded ? t('from_invented')
      : t('from_recorded', { i: result.path.recorded, n: home.recorded.evenings.length })
        + (home.recorded.guessed.length ? t('partly_guessed', { rooms: names(home.recorded.guessed) }) : '');
    $('total').textContent = (home.rooms.some(r => r.window) ? t('total_street', { h: Math.floor(lit / 60), m: lit % 60 }) : '')
      + t('total', { n: num(result.total) })
      + (top ? t('total_top', { lamp: top.lamp.name, n: num(top.peak) }) : '')
      + (steps ? t('total_steps', { n: steps }) : '');
    const seconds = params.wave.period * 60 / +$('speed').value;
    $('wave-pace').textContent = params.wave.amount === 0 ? ''
      : params.wave.period * 60 < params.min_gap * 4 ? t('pace_gap', { n: num(params.min_gap) })
      : t('pace', { n: num(seconds, 1) }) + (seconds < 1 ? t('pace_slow') : '');
  }

  /* ---------- update and playback ---------- */
  let stamp = 0;
  let reading = null; // the read of real evenings that is still running
  function update() {
    result = Engine.run(home, params);
    result.stamp = ++stamp;
    now = Math.min(result.to, Math.max(result.from, now));
    for (const sync of syncers) sync();
    $('seed').value = params.seed;
    $('source').value = home.recorded || reading ? 'recorded' : 'invented';
    root.querySelectorAll('#names .row-lamp').forEach((row, i) => row.classList.toggle('off', !!home.lamps[rows.filter(r => !r.room)[i].lamp].muted));
    describeTotals();
    panel.clear();
    keep();
    if (!playing) draw(1);
  }
  function draw(blend) { drawPlan(blend); drawScore(); describe(); }
  let lastFrame = 0, pending = 0;
  function frame(ms) {
    if (!playing) return;
    const dt = Math.min(0.1, Math.max(0, ms - lastFrame) / 1000);
    lastFrame = ms;
    now += dt * +$('speed').value;
    if (now >= result.to) { now = result.to; setPlaying(false); return; }
    draw(1 - Math.exp(-dt / 0.09)); // short smoothing keeps fast waves from strobing
    pending = requestAnimationFrame(frame);
  }
  function setPlaying(on) {
    if (on && now >= result.to) now = result.from;
    playing = on;
    $('play').textContent = t(on ? 'pause' : 'play');
    cancelAnimationFrame(pending);
    if (on) { lastFrame = performance.now(); pending = requestAnimationFrame(frame); } else draw(1);
  }
  const seek = t => { now = Math.min(result.to, Math.max(result.from, t)); draw(1); };

  $('play').onclick = () => setPlaying(!playing);
  $('speed').onchange = describeTotals;
  $('zoom').onchange = () => draw(1);
  $('arrange').onclick = () => { setArranging(!arranging); keep(); };
  $('seed').onchange = () => { params.seed = Math.max(1, Math.round(+$('seed').value) || 1); update(); };
  $('next-evening').onclick = () => { params.seed += 1; update(); };
  $('track').addEventListener('pointerdown', e => { scrub = view(); $('track').setPointerCapture(e.pointerId); scrubTo(e); });
  $('track').addEventListener('pointermove', e => { if (scrub) scrubTo(e); });
  for (const type of ['pointerup', 'pointercancel']) $('track').addEventListener(type, () => { scrub = null; draw(1); });
  function scrubTo(e) {
    const box = $('track').getBoundingClientRect();
    seek(scrub[0] + (e.clientX - box.left) / box.width * (scrub[1] - scrub[0]));
  }
  $('track').addEventListener('keydown', e => {
    const jump = { ArrowLeft: -300, ArrowRight: 300, PageDown: -3600, PageUp: 3600, Home: -1e6, End: 1e6 }[e.key];
    if (jump) { e.preventDefault(); seek(now + jump); }
  });

  /* ---------- real evenings ---------- */
  const tell = text => { $('source-note').textContent = text; $('source-note').hidden = !text; };
  async function readEvenings() { // nothing is kept: every choice reads again
    const at = Date.now() / 1000, late = new Promise((_, no) => setTimeout(no, 20000, new Error('no answer within 20 s')));
    const history = await Promise.race([card.hass.callWS(Learner.query(home, at)), late]);
    return Learner.learn(history, at, card.hass.config.time_zone, home);
  }
  $('source').onchange = async () => {
    const mine = reading = $('source').value === 'recorded' ? {} : null; // a newer choice replaces this one
    if (!mine) { delete home.recorded; tell(t('source_hint')); update(); return; }
    tell(t('reading'));
    panel.clear();
    let found;
    try { found = await readEvenings(); } catch (err) { console.warn('vacation-light-card:', err); }
    if (reading !== mine || closed) return;
    reading = null;
    const rest = (found?.skipped ? t('rest_skipped', { n: num(found.skipped) }) : '')
      + (found?.outages ? t('rest_outages', { n: num(found.outages) }) : '')
      + (found?.silent.length ? t('rest_silent', { rooms: names(found.silent) }) : '');
    if (!found) tell(t('read_failed'));
    else if (!found.evenings.length) tell(t('read_none', { rest }));
    else {
      home.recorded = { guessed: found.guessed, evenings: found.evenings, chance: secretChance() };
      tell(t('read_ok', { n: num(found.evenings.length), rest }));
    }
    update();
  };

  /* ---------- keeping the settings ---------- */
  let kept;
  function keep() {
    const json = JSON.stringify(keepable(home, params));
    if (kept && json !== kept) card.save(JSON.parse(json));
    kept = json;
  }

  buildControls();
  trim();
  buildScore();
  result = Engine.run(home, params);
  now = result.path.arrive;

  /* ---------- vacation ---------- */
  const namesOf = lamps => lamps.map(l => l.name).join(', ');
  const panel = vacationPanel(card, status, {
    stops: dates => obstacles({ home, params, total: result.total, dates, reading: !!reading, offline: isOffline }),
    notes() {
      const playing = home.lamps.filter(l => !l.muted);
      const route = l => { const entity = card.hass.entities[l.entity_id]; return entity && (card.routes[entity.platform] ?? 'unknown'); };
      const away = playing.filter(isOffline), cloud = playing.filter(l => route(l) === 'cloud'), unknown = playing.filter(l => route(l) === 'unknown');
      return [
        ...(follows(home, params) ? [t('vacation_recorded')] : []),
        ...(away.length && away.length < playing.length ? [t('vacation_offline', { lamps: namesOf(away) })] : []),
        ...(cloud.length ? [t('vacation_cloud', { lamps: namesOf(cloud) })] : []),
        ...(unknown.length ? [t('vacation_unknown', { lamps: namesOf(unknown) })] : []),
      ];
    },
    draft: dates => draft(home, params, dates),
  });
  $('layers').before(panel.node);

  $('edit').onclick = card.edit;
  $('source-box').hidden = !home.rooms.some(r => r.motion);
  if (!$('source-box').hidden) tell(t('source_hint'));
  setArranging(false);
  update();
  const resized = new ResizeObserver(() => drawScore());
  resized.observe($('track'));
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) setPlaying(true);

  let offline = home.lamps.map(l => +isOffline(l)).join('');
  return {
    refresh() { // called for every change in Home Assistant, so it does nothing most of the time
      const next = home.lamps.map(l => +isOffline(l)).join('');
      if (next !== offline) { offline = next; describe(); panel.draw(); }
    },
    status: panel.status,
    problem(text) { $('problem').textContent = text; $('problem').hidden = !text; },
    close() {
      closed = true; playing = false; reading = null;
      cancelAnimationFrame(pending);
      resized.disconnect();
      delete home.recorded; result = null;
    },
  };
}
