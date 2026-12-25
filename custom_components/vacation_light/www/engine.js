// Pure model: home + params -> path and lamp commands. No DOM, no clock, no language.
// Times are seconds after midnight of the evening's date and may exceed 86400.
export const Engine = (() => {
  const LATEST = 93600; // 02:00, the end of a recorded evening
  const DARK = 20; // evenings without light in a row until the search for one ends
  const OFF = Object.freeze({ on: false, b: 0 });
  const PALETTES = {
    sunset: { a: [335, 75], b: [32, 85] },
    embers: { a: [6, 95], b: [42, 70] },
    ocean: { a: [172, 80], b: [230, 85] },
    aurora: { a: [140, 75], b: [282, 75] },
  };
  const DEFAULTS = {
    seed: 1, start: 990, bed: 1395, min_gap: 5,
    motion: { amount: 1, detours: 2, lag: 5, fade: 4, random: 0.6 },
    dim: { amount: 1, from: 1200, b0: 90, b1: 20, k0: 4000, k1: 2200 },
    wave: { amount: 0.35, period: 12, shift: 0.12, target: 'both', palette: 'embers' },
  };

  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const lerp = (a, b, x) => a + (b - a) * x;
  const mix = (a, b, x) => a.map((v, i) => lerp(v, b[i], x));
  const ease = x => x * x * (3 - 2 * x);

  function rng(seed) { // mulberry32
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const normal = r => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

  function hsToRgb([h, s]) {
    const f = n => {
      const k = (n + h / 60) % 6;
      return 255 * (1 - (s / 100) * Math.max(0, Math.min(k, 4 - k, 1)));
    };
    return [f(5), f(3), f(1)];
  }
  function rgbToHs([r, g, b]) {
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    if (!d) return [0, 0];
    const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [h * 60, 100 * d / max];
  }
  function kelvinToRgb(k) { // Tanner Helland's fit; an approximation for the screen only
    const t = k / 100;
    const r = t <= 66 ? 255 : 329.7 * Math.pow(t - 60, -0.1332);
    const g = t <= 66 ? 99.47 * Math.log(t) - 161.1 : 288.1 * Math.pow(t - 60, -0.0755);
    const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5 * Math.log(t - 10) - 305;
    return [r, g, b].map(v => clamp(v, 0, 255));
  }

  // A recorded evening, clipped to the chosen hours. Chance shifts it by up to 15 minutes and
  // stretches every stay a little; at 0 it runs exactly as recorded. The evening ends when the
  // last lamp goes out, but not before 21:00: movement that stops earlier means out, not asleep.
  // The chosen bedtime does not apply.
  // This chance comes with the evenings and not from the seed: the seed is stored, and with it anybody
  // could calculate the real times. Half of it stays the same every time the evening comes, else the mean of
  // all nights would be the real evening. Another amount of chance draws anew, else two plans would tell it.
  function replay(home, p) {
    const { evenings, chance } = home.recorded, n = evenings.length, index = (((p.seed - 1) % n) + n) % n;
    const evening = evenings[index], vary = p.motion.random;
    const always = chance(`evening ${index} ${vary}`), tonight = chance(`night ${p.seed} ${vary}`);
    const marks = evening.flatMap(([, from, to]) => [from, to]), length = marks[marks.length - 1] - marks[0];
    const parts = marks.slice(1).map((t, i) => (t - marks[i]) * Math.exp(0.35 * vary * (normal(always) + normal(tonight)) / Math.SQRT2));
    const scale = length / parts.reduce((a, b) => a + b, 0);
    let t = marks[0] + (always() * 2 - 1) * 900 * vary;
    const at = [t, ...parts.map(l => t += l * scale)];
    const start = p.start * 60, end = LATEST;
    const visits = evening.map(([room], i) => ({ room, from: Math.max(start, at[2 * i]), to: Math.min(end, at[2 * i + 1]) }))
      .filter(v => v.to > v.from);
    const bed = visits.length ? Math.min(end, Math.max(75600, visits[visits.length - 1].to + p.motion.lag * 60)) : end;
    return { arrive: visits[0]?.from ?? end, bed, visits, recorded: index + 1 };
  }

  // One person's evening: the routine scaled to fit, with short detours cut into long stays.
  function buildPath(home, p) {
    const vary = p.motion.random, seed = vary > 0 ? p.seed : 0;
    const main = rng(seed * 2 + 1), side = rng(seed * 2 + 2);
    const evening = (p.bed - p.start) * 60; // short evenings vary less, so bedtime never precedes arrival
    const arrive = p.start * 60 + main() * Math.min(2400, evening * 0.2) * vary;
    const bed = p.bed * 60 + (main() * 2 - 1) * Math.min(2100, evening * 0.15) * vary;
    const entry = 90;
    const lengths = home.routine.map(s => s.min * Math.exp(0.5 * vary * normal(main)));
    const scale = (bed - arrive - entry) / lengths.reduce((a, b) => a + b, 0);

    const gap = () => p.motion.detours > 0
      ? Math.max(240, 3600 / p.motion.detours * lerp(1, -Math.log(1 - side()), vary)) : Infinity;
    const pick = notRoom => {
      const pool = home.detours.filter(d => d.room !== notRoom);
      if (!pool.length) return null;
      let x = side() * pool.reduce((a, d) => a + d.weight, 0);
      return pool.find(d => (x -= d.weight) < 0) || pool[pool.length - 1];
    };

    const stays = [{ room: home.hub, from: arrive, to: arrive + entry }];
    let t = arrive + entry, next = t + gap();
    home.routine.forEach((s, i) => {
      const end = i === home.routine.length - 1 ? bed : t + lengths[i] * scale;
      if (end - t < 900) next = Math.max(next, end + 240);
      while (next < end) {
        const d = pick(s.room);
        if (!d) { next = home.detours.length ? end + gap() : Infinity; break; } // already in the only room to go to, or there is none
        const len = d.min * 60 * Math.exp(0.5 * vary * normal(side));
        if (next + len + 240 > end) { next = end + gap(); break; }
        stays.push({ room: s.room, from: t, to: next }, { room: d.room, from: next, to: next + len });
        t = next + len;
        next = t + gap();
      }
      stays.push({ room: s.room, from: t, to: end });
      t = end;
    });

    const visits = [];
    for (const s of stays) {
      const last = visits[visits.length - 1];
      if (last && last.room === s.room) { last.to = s.to; continue; }
      if (last && last.room !== home.hub && s.room !== home.hub) { // every way leads through the hub
        const walk = Math.min(20 + side() * 20, (s.to - s.from) / 3);
        visits.push({ room: home.hub, from: s.from, to: s.from + walk });
        visits.push({ room: s.room, from: s.from + walk, to: s.to });
      } else visits.push({ ...s });
    }
    return { arrive, bed, visits };
  }

  function litSpans(lamp, path, p, fade) {
    const spans = [];
    for (const v of path.visits) {
      if (v.room !== lamp.room || v.to - v.from < lamp.min_stay * 60) continue;
      const a = v.from, z = Math.min(path.bed, Math.max(v.to + p.motion.lag * 60, a + fade));
      const last = spans[spans.length - 1];
      if (last && a <= last.z + fade) last.z = Math.max(last.z, z); else spans.push({ a, z });
    }
    return spans;
  }

  function quantise(lamp, s) {
    if (!s.on) return OFF;
    const raw = clamp(Math.round(s.b * 2.55), 1, 255);
    const q = { on: true, b: raw / 2.55, raw };
    if (s.rgb) { q.hs = rgbToHs(s.rgb).map(v => Math.round(v * 10) / 10); q.rgb = hsToRgb(q.hs); }
    else if (s.k) { q.k = clamp(Math.round(s.k / 10) * 10, ...lamp.kelvin); q.rgb = kelvinToRgb(q.k); }
    else q.rgb = kelvinToRgb(3000);
    return q;
  }
  // 1 = the difference just becomes worth a command.
  function deviation(a, c) {
    let d = Math.abs(a.b - c.b) / Math.max(0.8, Math.max(a.b, c.b) * 0.045);
    if (a.k && c.k) d = Math.max(d, Math.abs(a.k - c.k) / 110);
    else if (a.rgb && c.rgb) for (let i = 0; i < 3; i++) d = Math.max(d, Math.abs(a.rgb[i] - c.rgb[i]) / 13);
    return d;
  }

  function planLamp(lamp, rank, path, p) {
    const { motion, dim, wave } = p;
    const fade = Math.max(1, motion.fade), start = p.start * 60, bed = motion.amount > 0 ? path.bed : p.bed * 60;
    const spans = motion.amount > 0 ? litSpans(lamp, path, p, fade) : [];
    const ramp = (t, a, z) => clamp(Math.min((t - a) / fade, 1 - (t - z) / fade), 0, 1);
    const gate = t => {
      let here = 0;
      for (const s of spans) if (t >= s.a && t <= s.z + fade) here = Math.max(here, ramp(t, s.a, s.z));
      return ramp(t, start, bed) * lerp(1, here, motion.amount);
    };
    const dimFrom = Math.min(dim.from * 60, bed - 900); // so the bedtime values are always reached
    const waving = wave.amount > 0;
    const palette = PALETTES[wave.palette];
    const hueSpan = ((palette.b[0] - palette.a[0] + 540) % 360) - 180;

    const sample = (t, g) => {
      if (g <= 1e-6) return OFF;
      if (lamp.color === 'onoff') return g < 0.5 ? OFF : { on: true, b: 100 };
      const x = ease(clamp((t - dimFrom) / (bed - dimFrom), 0, 1));
      let b = lerp(85, lerp(dim.b0, dim.b1, x), dim.amount) * lamp.share * g;
      let k = lerp(3000, lerp(dim.k0, dim.k1, x), dim.amount);
      let rgb;
      if (waving) {
        const crest = 0.5 + 0.5 * Math.cos(2 * Math.PI * (t / (wave.period * 60) - rank * wave.shift));
        if (wave.target !== 'color') b *= 1 - wave.amount * 0.92 * (1 - crest);
        if (wave.target !== 'brightness') {
          if (lamp.color === 'rgb') {
            const hs = [(palette.a[0] + hueSpan * crest + 360) % 360, lerp(palette.a[1], palette.b[1], crest)];
            rgb = mix(kelvinToRgb(clamp(k, ...lamp.kelvin)), hsToRgb(hs), wave.amount);
            const top = Math.max(...rgb);
            rgb = rgb.map(v => v * 255 / top);
          } else k += wave.amount * 900 * (crest * 2 - 1);
        }
      }
      if (rgb) return { on: true, b, rgb };
      return lamp.color === 'none' ? { on: true, b } : { on: true, b, k: clamp(k, ...lamp.kelvin) };
    };

    const cmds = [];
    let cur = OFF;
    const send = (t, d, s) => {
      const q = quantise(lamp, s);
      if (q.on === cur.on && q.raw === cur.raw && q.k === cur.k && String(q.hs) === String(cur.hs)) return;
      cmds.push({ t, d, to: q });
      cur = q;
    };
    const between = (a, c, x) => ({
      b: lerp(a.b, c.b, x), k: a.k && c.k ? lerp(a.k, c.k, x) : undefined,
      rgb: !a.k && a.rgb && c.rgb ? mix(a.rgb, c.rgb, x) : undefined,
    });

    // Between two knots the lamp either fades in or out, or holds and only follows dimming and wave.
    const knots = [start, start + fade, bed, bed + fade, dimFrom];
    for (const s of spans) knots.push(s.a, s.a + fade, s.z, s.z + fade);
    const line = [...new Set(knots)].filter(t => t >= start && t <= bed + fade).sort((a, b) => a - b);
    for (let i = 0; i + 1 < line.length; i++) {
      const u = line[i], v = line[i + 1], gu = gate(u), gv = gate(v), gm = gate((u + v) / 2);
      if (Math.max(gu, gv, gm) <= 1e-6) continue;
      const hold = Math.abs(gu - gv) < 1e-6 && Math.abs(gu - gm) < 1e-6;
      if (!hold && (lamp.transition || v - u <= p.min_gap)) { send(u, lamp.transition ? v - u : 0, sample(v, gv)); continue; }
      if (!lamp.transition) { // no transition support: the lamp jumps, so climb in small steps
        for (let t = u; t < v - 1e-6; t += p.min_gap) {
          const at = hold ? t : Math.min(t + p.min_gap, v);
          const s = sample(at, hold ? gu : gate(at));
          if (s.on !== cur.on || (s.on && deviation(cur, s) > 1)) send(t, 0, s);
        }
        continue;
      }
      const longest = waving ? Math.max(p.min_gap, Math.min(300, wave.period * 15)) : 300;
      for (let t = u; t < v - 1e-6;) { // longest straight fade that stays close to the curve
        let len = Math.min(longest, v - t);
        const fits = l => {
          const end = sample(t + l, gu);
          for (let j = 1; j < 6; j++) if (deviation(between(cur, end, j / 6), sample(t + l * j / 6, gu)) > 1) return false;
          return true;
        };
        while (len > p.min_gap && !fits(len)) len = Math.max(p.min_gap, len * 0.6);
        if (v - t - len < p.min_gap / 2) len = v - t;
        const s = sample(t + len, gu);
        if (!cur.on || deviation(cur, s) > 0.5) send(t, len, s);
        t += len;
      }
    }

    let peak = 0;
    for (let i = 0, j = 0; i < cmds.length; i++) {
      while (cmds[i].t - cmds[j].t >= 60) j++;
      peak = Math.max(peak, i - j + 1);
    }
    return { lamp, rank, cmds, peak };
  }

  const lampX = (home, lamp) => home.rooms.find(r => r.id === lamp.room).x + lamp.x;

  function run(home, p) {
    const path = home.recorded ? replay(home, p) : buildPath(home, p);
    const active = home.lamps.filter(l => !l.muted).sort((a, b) => lampX(home, a) - lampX(home, b));
    const lamps = home.lamps.map(l => l.muted ? { lamp: l, rank: -1, cmds: [], peak: 0 } : planLamp(l, active.indexOf(l), path, p));
    const from = p.start * 60, to = (path.recorded && p.motion.amount > 0 ? path.bed : p.bed * 60) + 3600;
    const front = lamps.filter(l => home.rooms.find(r => r.id === l.lamp.room).window);
    let seen = 0; // seconds with light in a window that faces the street
    for (let t = from; t < to; t += 60) if (front.some(l => stateAt(l.cmds, t).on)) seen += 60;
    return { path, lamps, from, to, seen, total: lamps.reduce((n, l) => n + l.cmds.length, 0) };
  }

  function lastIndex(cmds, t) {
    let lo = 0, hi = cmds.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (cmds[m].t <= t) lo = m + 1; else hi = m; }
    return lo - 1;
  }
  // What the lamp shows at t if it executes exactly the commands and nothing else.
  function stateAt(cmds, t) {
    const i = lastIndex(cmds, t);
    if (i < 0) return OFF;
    const { t: t0, d, to } = cmds[i], from = i ? cmds[i - 1].to : OFF;
    const x = d > 0 ? Math.min(1, (t - t0) / d) : 1;
    if (x >= 1) return to;
    if (!from.on) return { ...to, b: to.b * x };
    if (!to.on) return { ...from, b: from.b * (1 - x) };
    return { on: true, b: lerp(from.b, to.b, x), rgb: mix(from.rgb, to.rgb, x), k: to.k && from.k ? lerp(from.k, to.k, x) : undefined, hs: to.hs };
  }
  const rateAt = (cmds, t) => lastIndex(cmds, t) - lastIndex(cmds, t - 60);

  const pad = n => String(n).padStart(2, '0');
  const clock = (t, secs) => {
    const s = Math.floor(t + 1e-6);
    return `${pad(Math.floor(s / 3600) % 24)}:${pad(Math.floor(s / 60) % 60)}${secs ? ':' + pad(s % 60) : ''}`;
  };
  const round = (x, n) => Math.round(x * 10 ** n) / 10 ** n;

  // One evening as the player in Home Assistant takes it: [seconds, lamp, transition, brightness, color].
  function commands(result, lampIndex) {
    const list = [];
    result.lamps.forEach(({ cmds }, i) => {
      for (const { t, d, to } of cmds) list.push([round(t, 1), lampIndex[i], round(d, 1), to.on ? to.raw : 0, to.on ? to.hs || to.k || null : null]);
    });
    return list.sort((x, y) => x[0] - y[0]);
  }
  // One evening per date. The first is the one on screen, every further one takes the next seed.
  // Seeds without light are left out: a dark flat is what the plan is meant to avoid.
  function plan(home, p, dates) {
    const playing = home.lamps.filter(l => !l.muted), index = home.lamps.map(l => playing.indexOf(l));
    let seed = p.seed;
    const evening = () => commands(run(home, { ...p, seed: seed++ }), index);
    const nights = dates.map(date => {
      let list = evening();
      for (let i = 0; !list.length && i < DARK; i++) list = evening();
      return { date, commands: list };
    });
    return { lamps: playing.map(l => l.entity_id), nights };
  }

  return { DEFAULTS, PALETTES, run, stateAt, rateAt, plan, clock, hsToRgb };
})();
