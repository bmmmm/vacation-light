// Home Assistant's areas, devices and lamps -> the flat the engine works with. No DOM.
import { addOpening, hubOf, openingsOf, put } from './plan.js';

export const USES = ['living', 'kitchen', 'bedroom', 'bath', 'hall', 'other'];
const WORDS = { // first guess from the name of an area; people correct it in the form
  hall: /flur|diele|eingang|korridor|hall|corridor|entry|entrance|foyer/i,
  living: /wohn|stube|living|lounge|family/i,
  kitchen: /küche|kueche|kitchen/i,
  bedroom: /schlaf|bed ?room/i,
  bath: /\bbad|bad\b|bath|dusche|shower|\bwc\b|toilet/i,
};
export const guessUse = name => Object.keys(WORDS).find(use => WORDS[use].test(name)) || 'other';

const W = 45, H = 33, GAP = 2; // a room in the plan
const RGB = ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'], TRANSITION = 32;

// What the engine has to know about a lamp.
export function describeLamp(id, state) {
  const a = state?.attributes || {}, modes = a.supported_color_modes || [];
  const color = modes.some(m => RGB.includes(m)) ? 'rgb' : modes.includes('color_temp') ? 'temp' : modes.length && modes.every(m => m === 'onoff') ? 'onoff' : 'none';
  const kelvin = [a.min_color_temp_kelvin || 2000, a.max_color_temp_kelvin || 6500].sort((x, y) => x - y); // some integrations swap them
  return { entity_id: id, name: a.friendly_name || id, color, kelvin, transition: !!(a.supported_features & TRANSITION) };
}

// A lamp that is not there right now cannot say what it can do. What was known stays.
function lampNow(id, state, known) {
  if (!known || state?.attributes.supported_color_modes) return describeLamp(id, state);
  const { entity_id, name, color, kelvin, transition } = known;
  return { entity_id, name, color, kelvin, transition };
}

// Everything that can take part, by area. routes: 'cloud' for integrations that go through their maker's servers,
// 'unknown' for those that do not tell. before: the flat as it was set up last time, its answers are filled in again.
export function survey(hass, routes = {}, before) {
  const areaOf = e => e.area_id || hass.devices[e.device_id]?.area_id;
  const usable = Object.values(hass.entities).filter(e => !e.hidden && !e.entity_category && areaOf(e));
  const name = id => hass.states[id]?.attributes.friendly_name || id;
  return Object.values(hass.areas).map(area => {
    const here = usable.filter(e => areaOf(e) === area.area_id).map(e => e.entity_id).sort();
    const lamps = here.filter(id => id.startsWith('light.')).map(id => {
      const state = hass.states[id];
      const why = (routes[hass.entities[id].platform] ?? 'unknown') || (!state || state.state === 'unavailable' ? 'offline' : Array.isArray(state.attributes.entity_id) ? 'group' : '');
      return { ...lampNow(id, state, before?.lamps.find(l => l.entity_id === id)), why };
    });
    const sensors = here.filter(id => id.startsWith('binary_sensor.') && ['motion', 'occupancy', 'presence'].includes(hass.states[id]?.attributes.device_class))
      .map(id => ({ id, name: name(id) }));
    const use = guessUse(area.name), known = before?.rooms.find(r => r.id === area.area_id);
    if (known?.motion && !here.includes(known.motion)) sensors.push({ id: known.motion, name: name(known.motion) });
    const answers = known ? { use: known.use || use, window: !!known.window, motion: known.motion || '', on: true }
      : { use, window: false, motion: sensors[0]?.id || '', on: !before && (lamps.length > 0 || use === 'hall') };
    return { id: area.area_id, name: area.name, sensors, lamps, ...answers };
  }).sort((a, b) => USES.indexOf(a.use) - USES.indexOf(b.use) || a.name.localeCompare(b.name));
}

// What the form asks about. Flats with the same answers differ only in what the form leaves alone.
export const answered = home => JSON.stringify(home?.rooms.map(r => [r.id, r.use, !!r.window, r.motion || '']).sort());

// Nobody's evening: it is drawn in the browser of whoever sets up the card. So homes do not start with the same one,
// and nobody can look up here what a home does.
const STAY = { living: [40, 160], kitchen: [15, 50], other: [15, 50], bath: [8, 20], bedroom: [15, 45] }; // minutes
const DETOUR = { kitchen: 4, bath: 3, bedroom: 2, other: 1 }; // how often, compared with each other
const drawn = (random, [low, high], step = 1) => low + step * Math.floor(random() * ((high - low) / step + 1));
const one = (random, list) => list[drawn(random, [0, list.length - 1])];

// Which evening it starts with, and when somebody comes home and goes to bed, in minutes after midnight.
// In steps of the sliders.
export const firstParams = (random = Math.random) => ({ seed: drawn(random, [1, 9999]), start: drawn(random, [960, 1110], 15), bed: drawn(random, [1320, 1425], 15) });

// Every room of the day once and some again, at last a living room. Then to the bathroom and to bed.
export function routineFor(rooms, hub, random = Math.random) {
  const inner = rooms.filter(r => r.id !== hub), of = (...uses) => inner.filter(r => uses.includes(r.use));
  const way = of('living', 'kitchen', 'other').map(room => ({ room, x: random() })).sort((a, b) => a.x - b.x).map(({ room }) => room);
  if (way.length > 1) for (let more = drawn(random, [1, 3]); more; more--) way.push(one(random, way.filter(r => r !== way.at(-1))));
  if (of('living').length && way.at(-1).use !== 'living') way.push(one(random, of('living')));
  for (const use of ['bath', 'bedroom']) if (of(use).length) way.push(one(random, of(use)));
  return {
    routine: way.length ? way.map(r => ({ room: r.id, min: drawn(random, STAY[r.use]) })) : (inner.length ? inner : rooms).map(r => ({ room: r.id, min: 30 })),
    detours: inner.filter(r => DETOUR[r.use]).map(r => ({ room: r.id, min: drawn(random, [3, 8]), weight: DETOUR[r.use] })),
  };
}

// Rooms with a window to the street stand on the left, the others fill up the columns behind them.
function layout(rooms) {
  const front = rooms.filter(r => r.window), inner = rooms.filter(r => !r.window);
  const rows = Math.max(1, front.length, Math.ceil(front.length ? inner.length / 2 : Math.sqrt(inner.length)));
  const columns = [...(front.length ? [front] : [])];
  for (let i = 0; i < inner.length; i += rows) columns.push(inner.slice(i, i + rows));
  return new Map(columns.flatMap((column, x) => column.map((r, y) => [r.id, { x: x * (W + GAP), y: y * (H + GAP) }])));
}

// The form -> the flat. What people have moved, drawn or switched off before stays as it was.
export function buildHome(areas, before, random) {
  const chosen = areas.filter(a => a.on);
  const quiet = { bedroom: 'stay', bath: 'guess' }, taken = new Set();
  const old = new Map(before?.rooms.map(r => [r.id, r])), place = layout(chosen), depth = before ? before.floor.h + GAP : 0;
  let extra = 0;
  const rooms = chosen.map(a => {
    const known = old.get(a.id);
    const at = known ? { x: known.x, y: known.y } : before ? { x: (extra++) * (W + GAP), y: depth } : place.get(a.id);
    const room = { id: a.id, name: a.name, use: a.use, ...at, w: known?.w ?? W, h: known?.h ?? H, spot: known?.spot ?? [23, 23] };
    // The answer "visible from the street" wins over the drawing.
    const openings = known ? openingsOf(known) : [];
    put(room, !a.window ? openings.filter(o => o.kind !== 'street') : openings.some(o => o.kind === 'street') ? openings
      : [...openings, { kind: 'street', wall: 'left', at: 0.5 }]);
    if (a.motion) room.motion = a.motion;
    if (quiet[a.use] && !taken.has(a.use)) { room.quiet = quiet[a.use]; taken.add(a.use); }
    return room;
  });
  const hub = hubOf(rooms, before?.hub);
  if (!rooms.some(r => r.door)) addOpening(rooms.find(r => r.id === hub), 'entrance', 'bottom');
  const lamps = chosen.flatMap(a => a.lamps.map(({ why, ...lamp }, i, all) => {
    const known = before?.lamps.find(l => l.entity_id === lamp.entity_id);
    if (known?.room === a.id) return { ...known, ...lamp };
    const { w, h } = rooms.find(r => r.id === a.id); // it may have another size by now
    const at = { x: Math.round(w * (i + 1) / (all.length + 1)), y: Math.min(h - 1, 11 + (i % 2) * 9) };
    return { ...lamp, room: a.id, ...at, shape: 'bulb', share: 1, min_stay: 0, ...((known ? known.muted : why) ? { muted: true } : {}) };
  }));
  const same = before && before.hub === hub && rooms.length === before.rooms.length && rooms.every(r => old.get(r.id)?.use === r.use);
  const floor = { w: Math.max(...rooms.map(r => r.x + r.w)), h: Math.max(...rooms.map(r => r.y + r.h)) };
  return { floor, hub, rooms, lamps, ...(same ? { routine: before.routine, detours: before.detours } : routineFor(rooms, hub, random)) };
}
