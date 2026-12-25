// The rules behind the card: evenings, learning, setup, texts. Run with: node --test tests/
// Homes, names and motion are invented.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { Engine } from '../custom_components/vacation_light/www/engine.js';
import { TEXTS, translator } from '../custom_components/vacation_light/www/i18n.js';
import { Keeper, OVERTAKEN } from '../custom_components/vacation_light/www/keeper.js';
import { Learner } from '../custom_components/vacation_light/www/learner.js';
import { MAX, MIN, addOpening, centre, hubOf, moveEntrance, moveOpening, nearest, openingLength, openingsOf, removeOpening, resize, trim, wallLength } from '../custom_components/vacation_light/www/plan.js';
import { answered, buildHome, describeLamp, firstParams, guessUse, routineFor, survey } from '../custom_components/vacation_light/www/setup.js';
import { MAX_BYTES, datesBetween, draft, keepable, later, obstacles, reason, secretChance, today } from '../custom_components/vacation_light/www/vacation.js';
import { vacationPanel } from '../custom_components/vacation_light/www/panel.js';

const RGB = { friendly_name: 'Ball', supported_color_modes: ['color_temp', 'hs'], min_color_temp_kelvin: 2000, max_color_temp_kelvin: 6500 };
const area = (area_id, name) => [area_id, { area_id, name }];
const entity = (entity_id, area_id, more = {}) => [entity_id, { entity_id, area_id, platform: 'demo', ...more }];
const sensor = name => ({ state: 'off', attributes: { friendly_name: name, device_class: 'motion' } });
function fake() {
  return {
    areas: Object.fromEntries([area('a1', 'Living room'), area('a2', 'Küche'), area('a3', 'Bedroom'), area('a4', 'Bathroom'), area('a5', 'Hallway'), area('a6', 'Attic')]),
    devices: { d1: { area_id: 'a2' } },
    entities: Object.fromEntries([
      entity('light.ball', 'a1'), entity('light.shelf', 'a1', { platform: 'far_away' }), entity('light.all', 'a1'), entity('light.gone', 'a1'),
      entity('light.stove', undefined, { device_id: 'd1' }), entity('light.bed', 'a3'), entity('light.mirror', 'a4'),
      entity('light.hidden', 'a1', { hidden: true }), entity('light.led', 'a1', { entity_category: 'config' }), entity('light.nowhere'),
      entity('binary_sensor.living', 'a1'), entity('binary_sensor.stove', 'a2'), entity('binary_sensor.bed', 'a3'), entity('binary_sensor.hall', 'a5'), entity('binary_sensor.door', 'a5'),
    ]),
    states: {
      'light.ball': { state: 'off', attributes: { ...RGB, supported_features: 32 } }, 'light.shelf': { state: 'on', attributes: { friendly_name: 'Shelf', supported_color_modes: ['brightness'] } },
      'light.all': { state: 'on', attributes: { friendly_name: 'All', supported_color_modes: ['onoff'], entity_id: ['light.ball'] } }, 'light.gone': { state: 'unavailable', attributes: { friendly_name: 'Gone' } },
      'light.stove': { state: 'off', attributes: { friendly_name: 'Stove', supported_color_modes: ['color_temp'], min_color_temp_kelvin: 6500, max_color_temp_kelvin: 2700 } },
      'light.bed': { state: 'off', attributes: { friendly_name: 'Bed', supported_color_modes: ['onoff'] } }, 'light.mirror': { state: 'off', attributes: { friendly_name: 'Mirror', supported_color_modes: ['brightness'] } },
      'binary_sensor.living': sensor('Living'), 'binary_sensor.stove': sensor('Stove'), 'binary_sensor.bed': sensor('Bed'), 'binary_sensor.hall': sensor('Hall'),
      'binary_sensor.door': { state: 'off', attributes: { friendly_name: 'Door', device_class: 'door' } },
    },
  };
}
const ROUTES = { far_away: 'cloud', demo: '' };
const answers = (hass = fake(), routes = ROUTES) => survey(hass, routes);
function flat(change = () => {}) { const areas = answers(); areas.find(a => a.id === 'a1').window = true; change(areas); return buildHome(areas, null, seeded(7)); }
const params = (change = {}) => { const p = structuredClone(Engine.DEFAULTS); for (const [k, v] of Object.entries(change)) p[k] = typeof v === 'object' ? { ...p[k], ...v } : v; return p; };

test('the use of a room is guessed from its name', () => {
  const names = { Wohnzimmer: 'living', 'Living Room': 'living', Küche: 'kitchen', Schlafzimmer: 'bedroom', Badezimmer: 'bath', Bad: 'bath', Gästebad: 'bath', Hallway: 'hall', Flur: 'hall', Office: 'other', Abstellkammer: 'other' };
  for (const [name, use] of Object.entries(names)) assert.equal(guessUse(name), use, name);
});

test('what lamps can do comes from their attributes', () => {
  assert.deepEqual(describeLamp('light.x', { attributes: { ...RGB, supported_features: 36 } }), { entity_id: 'light.x', name: 'Ball', color: 'rgb', kelvin: [2000, 6500], transition: true });
  const stove = describeLamp('light.stove', fake().states['light.stove']);
  assert.deepEqual([stove.color, stove.kelvin, stove.transition], ['temp', [2700, 6500], false]);
  assert.equal(describeLamp('light.x', { attributes: { supported_color_modes: ['onoff'] } }).color, 'onoff');
  assert.equal(describeLamp('light.x', { attributes: { supported_color_modes: ['brightness'] } }).color, 'none');
  assert.deepEqual(describeLamp('light.x', undefined), { entity_id: 'light.x', name: 'light.x', color: 'none', kelvin: [2000, 6500], transition: false });
});

test('the survey finds lamps and sensors by area', () => {
  const areas = answers(), by = Object.fromEntries(areas.map(a => [a.id, a]));
  assert.deepEqual(areas.map(a => a.use), ['living', 'kitchen', 'bedroom', 'bath', 'hall', 'other']);
  assert.deepEqual(by.a1.lamps.map(l => [l.entity_id, l.why]), [['light.all', 'group'], ['light.ball', ''], ['light.gone', 'offline'], ['light.shelf', 'cloud']]);
  assert.deepEqual(by.a2.lamps.map(l => l.entity_id), ['light.stove'], 'the area of the device counts');
  assert.deepEqual(by.a5.sensors.map(s => s.id), ['binary_sensor.hall'], 'a door contact is no motion sensor');
  assert.deepEqual(areas.filter(a => a.on).map(a => a.id), ['a1', 'a2', 'a3', 'a4', 'a5']);
  assert.equal(by.a4.motion, '');
  const mute = answers(fake(), { ...ROUTES, far_away: 'unknown' }).find(a => a.id === 'a1');
  assert.deepEqual(mute.lamps.map(l => l.why), ['group', '', 'offline', 'unknown'], 'an integration that does not tell is no local one');
  const unasked = answers(fake(), { far_away: 'cloud' }).find(a => a.id === 'a1');
  assert.deepEqual(unasked.lamps.map(l => l.why), ['unknown', 'unknown', 'unknown', 'cloud'], 'neither is one that nobody has asked');
});

test('the flat follows from the answers', () => {
  const home = flat();
  assert.equal(home.hub, 'a5');
  assert.deepEqual(home.rooms.find(r => r.id === 'a5').door, true);
  assert.deepEqual(home.rooms.filter(r => r.quiet).map(r => [r.id, r.quiet]), [['a3', 'stay'], ['a4', 'guess']]);
  assert.deepEqual(home.lamps.filter(l => l.muted).map(l => l.entity_id), ['light.all', 'light.gone', 'light.shelf']);
  assert(!JSON.stringify(home).includes('"why"'));
  assert.deepEqual(home.detours.map(d => d.room).sort(), ['a2', 'a3', 'a4']);
  const front = home.rooms.filter(r => r.window), rest = home.rooms.filter(r => !r.window);
  assert(front.length === 1 && front.every(f => rest.every(r => f.x < r.x)), 'windows face the street on the left');
  for (const a of home.rooms) {
    assert(a.x >= 0 && a.y >= 0 && a.x + a.w <= home.floor.w && a.y + a.h <= home.floor.h);
    for (const b of home.rooms) if (a !== b) assert(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, 'rooms overlap');
  }
  for (const l of home.lamps) { const r = home.rooms.find(room => room.id === l.room); assert(l.x > 0 && l.x < r.w && l.y > 0 && l.y < r.h); }
  const two = flat(areas => Object.assign(areas.find(a => a.id === 'a6'), { on: true, use: 'bedroom' }));
  assert.deepEqual(two.rooms.filter(r => r.quiet === 'stay').map(r => r.id), ['a3'], 'quiet stands for one bedroom only');
});

test('every home draws an evening of its own', () => {
  const rooms = Object.entries({ a: 'living', b: 'living', c: 'kitchen', d: 'other', e: 'bath', f: 'bedroom', g: 'bedroom', h: 'hall' }).map(([id, use]) => ({ id, use }));
  const evenings = new Set(), params = new Set();
  for (let seed = 1; seed <= 300; seed++) {
    const { routine, detours } = routineFor(rooms, 'h', seeded(seed)), way = routine.map(s => s.room).join('');
    assert.match(way, /^[abcd]*[ab]e[fg]$/);
    assert(!/(.)\1/.test(way) && [...'abcd'].every(id => way.includes(id)) && way.length > 5 && way.length < 11, way);
    assert(routine.every(s => Number.isInteger(s.min) && s.min >= 8 && s.min <= 160) && detours.every(d => d.min >= 3 && d.min <= 8 && d.weight > 0));
    assert.deepEqual(detours.map(d => d.room), ['c', 'd', 'e', 'f', 'g']);
    evenings.add(way);
    const first = firstParams(seeded(seed));
    assert(first.start >= 960 && first.start <= 1110 && first.bed >= 1320 && first.bed <= 1425 && first.seed >= 1 && first.seed <= 9999 && Object.values(first).every(Number.isInteger));
    assert(first.start % 15 === 0 && first.bed % 15 === 0, 'the sliders have steps of 15 minutes');
    params.add(first.start).add(first.bed);
  }
  assert(evenings.size > 100 && params.size === 11 + 8, `${evenings.size} ways, ${params.size} times`);
  assert.notDeepEqual(routineFor(rooms, 'h'), routineFor(rooms, 'h'), 'without a seed it is real chance');
  assert.notDeepEqual(firstParams(), firstParams());
  assert.deepEqual(routineFor(rooms.slice(2, 3), '', seeded(1)).routine.map(s => s.room), ['c']);
  assert.deepEqual(routineFor(rooms.slice(7), 'h').routine, [{ room: 'h', min: 30 }]);
  const noHall = routineFor(rooms.slice(0, 4), 'c', seeded(1)); // the first room is the way to all others then
  assert(![...noHall.routine, ...noHall.detours].some(s => s.room === 'c'));
  assert.deepEqual(flat().routine, flat().routine, 'the tests draw the same flat every time');
});

test('setting up again keeps what people did', () => {
  const before = flat();
  before.rooms[0].x = 7; before.lamps.find(l => l.entity_id === 'light.shelf').muted = undefined; before.lamps.find(l => l.entity_id === 'light.ball').x = 3;
  before.rooms.find(r => r.id === 'a1').motion = 'binary_sensor.elsewhere';
  before.routine = [{ room: 'a1', min: 99 }];
  const hass = fake();
  hass.states['light.ball'].attributes.friendly_name = 'New name';
  const again = survey(hass, ROUTES, before), living = again.find(a => a.id === 'a1');
  assert(living.window && living.motion === 'binary_sensor.elsewhere' && living.sensors.some(s => s.id === 'binary_sensor.elsewhere'));
  assert.equal(again.find(a => a.id === 'a6').on, false);
  const same = buildHome(again, before), ball = same.lamps.find(l => l.entity_id === 'light.ball');
  assert.deepEqual([same.rooms[0].x, ball.x, ball.name, !!same.lamps.find(l => l.entity_id === 'light.shelf').muted], [7, 3, 'New name', false]);
  assert.deepEqual(same.routine, before.routine);
  again.find(a => a.id === 'a6').on = true;
  again.find(a => a.id === 'a4').on = false;
  const other = buildHome(again, before), attic = other.rooms.find(r => r.id === 'a6');
  assert(!other.rooms.some(r => r.id === 'a4') && !other.lamps.some(l => l.room === 'a4'));
  assert(!other.routine.some(s => s.room === 'a4') && other.routine.some(s => s.room === 'a6'), 'the routine follows the rooms');
  assert(other.rooms.every(r => r === attic || r.y + r.h <= attic.y), 'a new room lies below the others');
});

test('a form shows old answers only if somebody has changed one of them', () => {
  const before = answered(flat()), room = (id, change) => flat(areas => Object.assign(areas.find(a => a.id === id), change));
  const rest = flat();
  rest.rooms.reverse(); rest.rooms[0].x = 9; rest.rooms[0].name = 'New name'; rest.lamps[0].muted = true; rest.routine = [];
  assert.equal(answered(rest), before);
  for (const change of [{ on: false }, { use: 'other' }, { window: true }, { motion: '' }]) assert.notEqual(answered(room('a3', change)), before, JSON.stringify(change));
  assert.notEqual(answered(null), before);
  const swapped = (...uses) => answered(flat(areas => ['a2', 'a3'].forEach((id, i) => Object.assign(areas.find(a => a.id === id), { use: uses[i], motion: '' }))));
  assert.notEqual(swapped('kitchen', 'bedroom'), swapped('bedroom', 'kitchen'));
});

test('a lamp keeps its answers when it moves or is not there', () => {
  const before = flat(), hass = fake(), lampOf = (home, id) => home.lamps.find(l => l.entity_id === id);
  lampOf(before, 'light.bed').muted = true;
  lampOf(before, 'light.shelf').muted = undefined;
  for (const id of ['light.bed', 'light.shelf']) hass.entities[id].area_id = 'a4';
  const moved = buildHome(survey(hass, ROUTES, before), before);
  assert.deepEqual(['light.bed', 'light.shelf'].map(id => [lampOf(moved, id).room, !!lampOf(moved, id).muted]), [['a4', true], ['a4', false]]);
  const gone = fake();
  delete gone.states['light.ball'];
  gone.states['light.stove'] = { state: 'unavailable', attributes: { friendly_name: 'Stove' } };
  const later = buildHome(survey(gone, ROUTES, before), before);
  for (const id of ['light.ball', 'light.stove']) assert.deepEqual(lampOf(later, id), lampOf(before, id), 'what it can do is still known');
});

test('small and strange homes work as well', () => {
  const keep = ids => areas => areas.forEach(a => { a.on = ids.includes(a.id); });
  for (const ids of [['a1', 'a2'], ['a1', 'a5'], ['a3', 'a4'], ['a6', 'a1'], ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']]) {
    const home = flat(keep(ids));
    for (let seed = 1; seed < 40; seed++) {
      const { path, lamps } = Engine.run(home, params({ seed }));
      assert(path.visits.length && path.visits.every(v => home.rooms.some(r => r.id === v.room) && v.to > v.from), ids.join());
      assert(lamps.every(l => !l.cmds.length || !l.cmds.at(-1).to.on), 'a lamp stays on');
    }
  }
});

test('an evening is ordered, polite and dark at its end', () => {
  const home = flat();
  for (const l of home.lamps) l.kelvin = [2900, 3300];
  for (let seed = 1; seed < 80; seed++) {
    const { path, lamps } = Engine.run(home, params({ seed }));
    for (const { lamp, cmds, peak } of lamps) {
      if (lamp.muted) { assert.equal(cmds.length, 0); continue; }
      assert(cmds.every((c, i) => !i || c.t >= cmds[i - 1].t) && !cmds.at(-1)?.to.on);
      assert(cmds.every(c => c.t <= path.bed + 1 && c.t >= 990 * 60));
      assert(peak <= 12, `${lamp.entity_id} ${peak}`);
      if (lamp.color === 'onoff') assert(cmds.every(c => !c.to.on || c.to.b === 100) && peak <= 2);
      if (lamp.color !== 'rgb') assert(cmds.every(c => !c.to.hs));
      if (['none', 'onoff'].includes(lamp.color)) assert(cmds.every(c => !c.to.k));
      assert(cmds.every(c => !c.to.k || (c.to.k >= 2900 && c.to.k <= 3300)), 'only what the lamp can do');
    }
  }
});

test('the plan is what the player expects', () => {
  const home = flat(), p = params({ seed: 5 }), plan = Engine.plan(home, p, ['2026-07-01', '2026-07-02']);
  assert.deepEqual(plan.lamps, home.lamps.filter(l => !l.muted).map(l => l.entity_id));
  assert.deepEqual(plan.nights.map(n => n.date), ['2026-07-01', '2026-07-02']);
  assert.notDeepEqual(plan.nights[0].commands, plan.nights[1].commands);
  assert.deepEqual(plan.nights[1].commands, Engine.plan(home, { ...p, seed: 6 }, ['x']).nights[0].commands, 'every night takes the next seed');
  assert.equal(plan.nights[0].commands.length, Engine.run(home, p).total, 'the first night is the one on screen');
  for (const { commands } of plan.nights) {
    const lit = new Set();
    let before = 0;
    for (const [at, lamp, transition, brightness, color] of commands) {
      assert(at >= before && at < 2 * 86400 && plan.lamps[lamp] && transition >= 0 && transition <= 3600 && Number.isInteger(brightness) && brightness >= 0 && brightness <= 255);
      assert(color === null || (Array.isArray(color) ? color[0] >= 0 && color[0] <= 360 && color[1] >= 0 && color[1] <= 100 : color >= 1000 && color <= 20000));
      before = at; if (brightness) lit.add(lamp); else lit.delete(lamp);
    }
    assert.equal(lit.size, 0);
  }
});

test('short trips go on after a stay in the only room they lead to', () => {
  const home = { ...flat(), routine: [{ room: 'a2', min: 90 }, { room: 'a1', min: 120 }], detours: [{ room: 'a2', min: 5, weight: 1 }] };
  const { visits } = Engine.run(home, params({ motion: { random: 0 } })).path;
  const living = visits.findIndex(v => v.room === 'a1');
  assert(living > 0 && visits.slice(living).some(v => v.room === 'a2'), visits.map(v => v.room).join());
});

test('evenings without light are replaced, and a plan without light is refused', () => {
  const only = id => { const home = flat(); for (const l of home.lamps) l.muted = l.entity_id !== id || undefined; return home; };
  const home = { ...only('light.bed'), detours: [], routine: [{ room: 'a1', min: 30 }] }, dates = ['2026-07-01', '2026-07-02', '2026-07-03'];
  assert.deepEqual(draft(home, params(), dates), { problem: 'vacation_dark' }, 'nobody ever goes to bed');
  const chance = secretChance();
  const real = rooms => ({ ...home, recorded: { guessed: [], chance, evenings: rooms.map(room => [['a5', 61200, 61260], [room, 61260, 79200]]) } }), p = params({ motion: { random: 0.5 } });
  const { plan } = draft(real(['a3', 'a1', 'a1', 'a3']), p, dates);
  assert.deepEqual(plan.nights.map(n => n.date), dates);
  const night = seed => Engine.plan(real(['a3', 'a1', 'a1', 'a3']), { ...p, seed }, ['x']).nights[0].commands;
  assert.deepEqual(plan.nights.map(n => n.commands), [night(1), night(4), night(5)], 'two evenings in the living room are left out');
  assert.deepEqual(draft(real(['a3', ...Array(21).fill('a1')]), p, dates), { problem: 'vacation_dark' }, 'one night without light is too many');
});

test('a vacation lasts up to sixty evenings and starts today at the earliest', () => {
  assert.deepEqual(datesBetween('2026-12-30', '2027-01-02', '2026-12-30'), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  assert.deepEqual(datesBetween('2026-07-01', '2026-07-01', '2026-06-30'), ['2026-07-01']);
  assert.equal(datesBetween('2026-07-01', later('2026-07-01', 59), '2026-07-01').length, 60);
  for (const [first, last] of [['2026-07-01', later('2026-07-01', 60)], ['2026-07-02', '2026-07-01'], ['2026-06-30', '2026-07-03'], ['', '2026-07-03'], ['2026-07-02', '']]) assert.deepEqual(datesBetween(first, last, '2026-07-01'), [], `${first} ${last}`);
  const at = Date.UTC(2026, 6, 1, 11);
  assert.deepEqual(['UTC', 'Pacific/Auckland', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'].map(zone => today(zone, at)), ['2026-07-01', '2026-07-01', '2026-07-02', '2026-07-01']);
  assert.equal(today('Pacific/Pago_Pago', at - 3600e3), '2026-06-30');
});

test('a start is refused as long as something speaks against it', () => {
  const home = flat(), recorded = { guessed: [], evenings: [EVENING] }, fine = { home, params: params(), total: 500, dates: ['2026-07-01'], reading: false, offline: () => false };
  const muted = { ...home, lamps: home.lamps.map(l => ({ ...l, muted: true })) }, real = { ...home, recorded };
  assert.deepEqual(obstacles(fine), []);
  assert.deepEqual(obstacles({ ...fine, home: muted }), ['vacation_lamps']);
  assert.deepEqual(obstacles({ ...fine, offline: () => true }), ['vacation_unreachable']);
  assert.deepEqual(obstacles({ ...fine, offline: l => l.entity_id !== 'light.ball' }), [], 'one lamp is enough');
  assert.deepEqual(obstacles({ ...fine, offline: l => !l.muted }), ['vacation_unreachable'], 'one that does not play is not');
  assert.deepEqual(obstacles({ ...fine, total: 0 }), ['vacation_dark']);
  assert.deepEqual(obstacles({ ...fine, dates: [] }), ['vacation_dates']);
  assert.deepEqual(obstacles({ ...fine, reading: true }), ['vacation_reading']);
  assert.deepEqual(obstacles({ ...fine, total: 10000, dates: Array(60).fill('2026-07-01') }), ['vacation_big']);
  const chance = random => params({ motion: { random } });
  assert.deepEqual(obstacles({ ...fine, home: real, params: chance(0.35) }), ['vacation_random']);
  assert.deepEqual(obstacles({ ...fine, home: real, params: chance(0.4) }), []);
  assert.deepEqual(obstacles({ ...fine, params: chance(0) }), [], 'an invented evening is nobody\'s');
  assert.deepEqual(obstacles({ ...fine, home: real, params: params({ motion: { random: 0, amount: 0 } }) }), [], 'lamps that ignore the motion do not show it');
});

test('a plan that does not fit into one message is refused', () => {
  const home = flat(), p = params({ min_gap: 1, motion: { amount: 0 }, wave: { amount: 1, period: 0.5 } }), dates = Array.from({ length: 12 }, (_, i) => later('2026-07-01', i));
  assert(JSON.stringify(Engine.plan(home, p, dates)).length > MAX_BYTES);
  assert.deepEqual(draft(home, p, dates), { problem: 'vacation_big' });
  assert.equal(draft(home, params(), dates).plan.nights.length, 12);
});

test('real evenings never leave the browser', () => {
  const home = { ...flat(), recorded: { guessed: [], evenings: [EVENING] }, more: 1 }, p = params(), kept = keepable(home, p);
  assert.deepEqual(Object.keys(kept.home).sort(), ['detours', 'floor', 'hub', 'lamps', 'rooms', 'routine']);
  assert.deepEqual([kept.home.rooms, kept.params], [home.rooms, p]);
});

test('every kind of error gets a readable reason', () => {
  const t = translator('en');
  assert.equal(reason(new Error('too large'), t), 'unexpected error (too large)');
  assert.equal(reason({ code: 'strange' }, t), 'unexpected error (strange)');
  for (const lost of [3, { type: 'result', success: false, error: { code: 3, message: 'Connection lost' } }]) assert.equal(reason(lost, t), 'no connection');
  assert.equal(reason({ code: 'evening_over', message: 'whatever' }, translator('de')), 'Der letzte Abend ist schon vorbei.');
  assert.equal(reason(undefined, t), 'unexpected error (undefined)');
  const german = (code, more) => reason({ code, message: 'English', ...more }, translator('de'));
  const stopped = german('home_assistant_error', { translation_domain: 'vacation_light', translation_key: 'not_running' });
  assert.equal(stopped, 'Die Integration „Urlaubslicht“ läuft gerade nicht.');
  assert.equal(german('unknown_command'), stopped); // Home Assistant starts and has not loaded it yet
  assert.equal(german('invalid_format'), 'Home Assistant nimmt die Daten nicht an. Lade die Seite neu und versuche es noch einmal.');
  assert.equal(german('unauthorized'), 'Das darf nur, wer Home Assistant verwaltet.');
  assert.equal(german('timeout'), 'Home Assistant hat nicht rechtzeitig geantwortet.');
  assert.equal(german('home_assistant_error'), 'unerwarteter Fehler (English)');
});

test('a start that the card itself refuses says why, without calling it unexpected', async () => {
  const made = [], node = () => ({ isConnected: true, focus() {}, append() {}, setAttribute() {}, replaceChildren(...kids) { this.kids = kids; } });
  globalThis.document = { createElement: () => { made.push(node()); return made.at(-1); } };
  try {
    const card = { t: translator('de'), language: 'de', hass: { config: { time_zone: 'Europe/Berlin' }, callWS: () => assert.fail('nothing is sent') } };
    vacationPanel(card, null, { stops: () => [], notes: () => [], draft: () => ({ problem: 'vacation_dark' }) });
    made.find(({ id }) => id === 'begin').onclick();
    await new Promise(setImmediate);
    assert.equal(made.find(({ id }) => id === 'vacation-notes').kids[0].textContent, `Das hat nicht geklappt: ${translator('de')('vacation_dark')}`);
  } finally { delete globalThis.document; }
});

const seeded = seed => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const REAL = [['a5', 61200, 61260], ['a2', 61260, 64800], ['a1', 64800, 79200], ['a3', 79200, 82800]];
// Real evenings in a window that has just been opened.
const opened = (home, evenings = [REAL]) => ({ ...home, recorded: { guessed: [], evenings, chance: secretChance() } });

test('a plan from real evenings holds no real time once chance is high enough', () => {
  const home = flat(), marks = REAL.flatMap(([, a, b]) => [a, b]);
  const distance = (seed, random) => Engine.run(opened(home), params({ seed, motion: { random } })).path.visits.flatMap((v, i) => [Math.abs(v.from - marks[2 * i]), Math.abs(v.to - marks[2 * i + 1])]);
  assert(distance(1, 0).every(d => d === 0), 'without chance it runs as recorded');
  const all = Array.from({ length: 200 }, (_, seed) => distance(seed + 1, 0.4)).flat(), mean = all.reduce((a, b) => a + b) / all.length;
  assert(mean > 120, `on average ${mean} s`);
  const nights = Array.from({ length: 200 }, (_, seed) => Engine.run(opened(home), params({ seed: seed + 1, motion: { random: 0.4 } })).path.visits), average = f => nights.reduce((sum, v) => sum + Math.abs(f(v)), 0) / nights.length;
  assert(average(v => v[0].from - 61200) > 120, 'the evening moves as a whole');
  assert(average(v => v[1].to - v[1].from - 3540) > 120, 'every stay gets longer or shorter');
  assert.deepEqual(Object.keys(Engine.plan(opened(home), params(), ['2026-07-01'])), ['lamps', 'nights']);
  const late = opened(home, [[['a5', 61200, 61260], ['a1', 61260, 90000]]]);
  assert(Engine.run(late, params({ bed: 1260, motion: { random: 0 } })).path.bed > 90000, 'the chosen bedtime does not cut a real evening');
});

test('nobody can calculate the real times from a plan', () => {
  const home = flat(), way = (window, seed, random = 0.4) => Engine.run(window, params({ seed, motion: { random } })).path.visits;
  const here = opened(home, [REAL, REAL.map(([room, a, b]) => [room, a + 600, b + 600])]);
  assert.deepEqual(way(here, 7), way(here, 7), 'the evening on screen is the one that gets planned');
  assert.deepEqual(draft(here, params({ motion: { random: 0.4 } }), ['x']).plan.nights[0].commands.length, Engine.run(here, params({ motion: { random: 0.4 } })).total);
  assert.notDeepEqual(way(here, 7), way(opened(home, here.recorded.evenings), 7), 'the seed is stored and must not be enough');
  const moved = seed => way(here, seed)[0].from - 61200 - (seed % 2 ? 0 : 600);
  assert.deepEqual([moved(3), moved(5), moved(4)], [moved(1), moved(1), moved(2)].map(Number), 'else the mean of all nights would tell when it was');
  assert.notEqual(moved(1), moved(2));
  assert.notEqual(way(here, 1)[1].to, way(here, 3)[1].to, 'the stays differ every time');
  assert(Math.abs(way(here, 1).at(-1).to - way(here, 1)[0].from - 21600) < 1e-6, 'the evening keeps its length');
  const windows = Array.from({ length: 60 }, (_, i) => ({ ...home, recorded: { guessed: [], evenings: [REAL], chance: secretChance(seeded(i + 1)) } }));
  const mean = f => values => values.reduce((sum, v) => sum + f(v), 0) / values.length, nights = Array.from({ length: 20 }, (_, i) => i + 1);
  const off = mean(w => Math.abs(mean(seed => way(w, seed)[1].to - way(w, seed)[1].from)(nights) - 3540))(windows);
  assert(off > 150, `the mean of twenty nights is only ${off} s off the length of a real stay`);
  const keys = [], noted = { ...home, recorded: { ...here.recorded, chance: key => { keys.push(key); return () => 0.5; } } };
  way(noted, 1, 0.4); way(noted, 1, 0.8); way(noted, 2, 0.4);
  assert.equal(new Set(keys).size, 6, 'the same values with another amount of chance would tell it as well');
});

test('secret chance is drawn once and stays the same after that', () => {
  let drawn = 0;
  const chance = secretChance(() => drawn++), a = chance('a'), b = chance('b');
  assert.deepEqual([a(), a(), b(), a(), chance('a')(), chance('b')()], [0, 1, 2, 3, 0, 2]);
  const real = secretChance()('a'), values = Array.from({ length: 1000 }, real);
  assert(values.every(x => x >= 0 && x < 1) && new Set(values).size > 990 && Math.max(...values) > 0.9 && Math.min(...values) < 0.1);
});

// A page with its keeper, and Home Assistant answers and tells when the test says so.
const [OLD, MINE, NEXT, THEIRS] = [1, 2, 3, 4].map(seed => ({ home: {}, params: { seed } })), settle = () => new Promise(setImmediate);
function keeping(t, first = { ...OLD, revision: 'old' }) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const saves = [], open = [], reports = [];
  const keeper = new Keeper(save => { saves.push(save); return new Promise((yes, no) => open.push({ yes, no })); }, () => reports.push(keeper.trouble));
  keeper.receive(first);
  return {
    keeper, saves, reports,
    sent: () => saves.map(s => s.setup.params.seed),
    wait: ms => t.mock.timers.tick(ms),
    hear: (setup, revision) => { keeper.receive({ ...setup, revision }); return [keeper.setup.params.seed, keeper.trouble]; },
    async works() { open.shift().yes(); await settle(); },
    async fails(err = 3) { open.shift().no(err); await settle(); },
  };
}

test('changes are saved after a pause and one after the other', async t => {
  const { keeper, saves, sent, reports, wait, works } = keeping(t, null);
  assert.equal(keeper.setup, null);
  keeper.save(MINE);
  wait(700);
  keeper.save(NEXT);
  wait(799);
  assert.deepEqual(sent(), []);
  wait(1);
  assert.deepEqual([sent(), saves[0].before, reports], [[3], [null], []]);
  keeper.save(MINE);
  wait(5000);
  assert.deepEqual(sent(), [3], 'the first one is still on its way');
  await works();
  wait(799);
  assert.deepEqual([sent(), reports], [[3], [undefined]]);
  wait(1);
  assert.deepEqual([sent(), saves[1].before, saves[1].revision !== saves[0].revision], [[3, 2], [saves[0].revision], true]);
  await works();
  wait(5000);
  assert.deepEqual([sent(), keeper.setup], [[3, 2], MINE]);
});

test('what Home Assistant tells does not disturb a change that is on its way', async t => {
  const { keeper, saves, sent, wait, hear, works } = keeping(t);
  keeper.save(MINE);
  assert.deepEqual([hear(OLD, 'old'), sent()], [[2, undefined], []], 'the vacation has changed, not the setup');
  wait(800);
  keeper.save(NEXT);
  assert.deepEqual([hear(OLD, 'old'), hear(MINE, saves[0].revision)], [[3, undefined], [3, undefined]], 'both are older than what is shown');
  await works();
  assert.deepEqual([hear(MINE, saves[0].revision), sent()], [[3, undefined], [2]], 'and the pause goes on');
  wait(800);
  await works();
  const { setup } = keeper;
  assert.deepEqual(hear(NEXT, saves[1].revision), [3, undefined]);
  assert.equal(keeper.setup, setup, 'nothing has to be drawn again');
});

test('what somebody else saves stays, and a change that is gone is no secret', async t => {
  const { keeper, saves, sent, wait, hear, fails, works } = keeping(t);
  assert.deepEqual(hear(THEIRS, 'x'), [4, undefined]);
  keeper.save(MINE);
  assert.deepEqual(hear(OLD, 'y'), [1, OVERTAKEN], 'theirs came first');
  assert.deepEqual(hear(OLD, 'y'), [1, OVERTAKEN], 'the note stays when Home Assistant says it again');
  wait(5000);
  assert.deepEqual(sent(), []);
  keeper.save(MINE);
  assert.equal(keeper.trouble, undefined, 'the note was about the change before');
  wait(800);
  assert.deepEqual(saves[0].before, ['y']);
  assert.deepEqual(hear(THEIRS, 'z'), [4, OVERTAKEN]);
  keeper.save(NEXT);
  await fails({ code: 'outdated' });
  assert.deepEqual([keeper.setup, keeper.trouble], [NEXT, undefined], 'this answer is not about the new change');
  wait(800);
  assert.deepEqual([sent(), saves[1].before], [[2, 3], ['z']]);
  await works();
  assert.deepEqual([keeper.trouble, hear(THEIRS, 'w')], [undefined, [4, undefined]], 'it was saved before');
});

test('Home Assistant refuses a change before it tells why', async t => {
  for (const wrapped of [false, true]) {
    const { keeper, sent, wait, hear, fails, reports } = keeping(t), refused = { code: 'outdated' };
    keeper.save(MINE);
    wait(800);
    await fails(wrapped ? { error: refused } : refused);
    wait(5000);
    assert.deepEqual([reports, sent()], [[OVERTAKEN], [2]]);
    assert.deepEqual(hear(THEIRS, 'x'), [4, OVERTAKEN]);
    t.mock.timers.reset();
  }
});

test('a change waits for the connection and goes out when it is back', async t => {
  const { keeper, saves, sent, reports, wait, hear, fails, works } = keeping(t);
  keeper.save(MINE);
  wait(800);
  await fails();
  wait(60000);
  assert.deepEqual([sent(), reports], [[2], [3]]);
  assert.deepEqual([hear(OLD, 'old'), sent(), saves[1].before], [[2, 3], [2, 2], ['old']]);
  await fails();
  keeper.save(NEXT);
  assert.equal(keeper.trouble, 3, 'still nothing is saved');
  wait(800);
  assert.deepEqual(saves[2].before, ['old', saves[1].revision], 'nobody knows whether the last one arrived');
  await fails();
  assert.deepEqual([hear(MINE, saves[1].revision), sent()], [[3, 3], [2, 2, 3, 3]], 'it did, and what came after it goes out');
  assert.deepEqual(saves[3].before, [saves[1].revision]);
  await works();
  assert.equal(keeper.trouble, undefined);
});

test('a save whose answer got lost is not repeated', async t => {
  const { keeper, saves, sent, wait, hear, fails } = keeping(t);
  keeper.save(MINE);
  wait(800);
  await fails();
  assert.equal(keeper.trouble, 3);
  assert.deepEqual(hear(MINE, saves[0].revision), [2, undefined]);
  wait(5000);
  keeper.flush(true);
  assert.deepEqual(sent(), [2]);
});

test('a change during a save that fails gets its own try', async t => {
  const { keeper, sent, wait, fails } = keeping(t);
  keeper.save(MINE);
  wait(800);
  keeper.save(NEXT);
  await fails({ code: 'invalid_format' });
  wait(800);
  assert.deepEqual([sent(), keeper.setup], [[2, 3], NEXT]);
});

test('whoever leaves does not wait', async t => {
  const { keeper, saves, sent, wait, fails, works } = keeping(t);
  keeper.flush(true);
  assert.deepEqual(sent(), []);
  keeper.save(MINE);
  keeper.flush(true);
  keeper.save(NEXT);
  keeper.flush();
  assert.deepEqual(sent(), [2]);
  keeper.flush(true);
  assert.deepEqual([sent(), saves[1].before], [[2, 3], ['old', saves[0].revision]]);
  await works();
  keeper.save(OLD);
  await works();
  wait(5000);
  assert.deepEqual([sent(), saves[2].before], [[2, 3, 1], [saves[1].revision]]);
  await works();
  for (const setup of [MINE, NEXT]) { keeper.save(setup); keeper.flush(true); }
  await fails();
  await works();
  wait(5000);
  assert.deepEqual([sent(), keeper.trouble], [[2, 3, 1, 2, 3], undefined], 'the last one arrived, so the one before it is not missed');
});

test('two pages never lose a change without a word, whatever the connection does', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let taken = 0, overtaken = 0;
  for (let run = 1; run <= 150; run++) {
    const random = seeded(run * 7919), chosen = list => list[Math.floor(random() * list.length)], stored = new Set([0]);
    let told = { home: {}, params: { seed: 0 }, revision: 'first' }, last = 0;
    const pages = [1, 2].map(() => {
      const page = { line: 'on', up: [{}], held: [], down: [], pending: new Set(), hears: false, mine: 0, unanswered: new Set() };
      page.keeper = new Keeper(save => new Promise((yes, no) => {
        if (page.line === 'off') { no(3); return; }
        const message = { save, yes, no };
        page.pending.add(message);
        (page.line === 'on' ? page.up : page.held).push(message); // the library keeps some back until it is connected again
      }), () => {});
      return page;
    });
    const tell = page => { const now = told; page.down.push(() => {
      const { setup, trouble } = page.keeper, before = setup?.params.seed ?? 0;
      page.keeper.receive(structuredClone(now));
      if (page.keeper.setup !== setup && !stored.has(before)) assert.equal(page.keeper.trouble, OVERTAKEN, `run ${run}: change ${before} is gone`);
    }); };
    const steps = {
      change(page) { if (page.keeper.setup) page.keeper.save({ home: {}, params: { seed: page.mine = ++last } }); },
      time() { t.mock.timers.tick(chosen([100, 400, 800])); },
      arrive(page) {
        const message = page.up.shift();
        if (!message) return;
        if (!message.save) { page.hears = true; tell(page); return; }
        const { setup, revision, before } = message.save, fine = before.includes(told.revision);
        page.down.push(() => { page.pending.delete(message); if (fine) message.yes(); else message.no({ code: 'outdated' }); });
        if (!fine) return;
        message.stored = true;
        told = { ...structuredClone(setup), revision };
        stored.add(setup.params.seed);
        pages.filter(p => p.hears).forEach(tell);
      },
      answer(page) { page.down.shift()?.(); },
      leave(page) { page.keeper.flush(true); },
      lose(page) {
        if (page.line !== 'on') return;
        Object.assign(page, { line: chosen(['off', 'held']), up: [], down: [], hears: false });
        page.pending.forEach(message => { if (message.stored) page.unanswered.add(message.save.setup.params.seed); message.no(3); });
        page.pending.clear();
      },
      back(page) { if (page.line !== 'on') Object.assign(page, { line: 'on', up: [...page.held, {}], held: [] }); },
    };
    const often = ['change', 'change', 'time', 'time', 'time', 'arrive', 'arrive', 'arrive', 'answer', 'answer', 'answer', 'answer', 'leave', 'lose', 'back', 'back'];
    for (let i = 0; i < 60; i++) { steps[chosen(often)](chosen(pages)); await settle(); }
    for (let i = 0; i < 40; i++) for (const step of ['back', 'arrive', 'answer', 'time']) { pages.forEach(steps[step]); await settle(); }
    for (const { keeper, mine, unanswered } of pages) {
      assert.deepEqual(keeper.setup.params, told.params, `run ${run}: both show what is stored`);
      const unsure = keeper.trouble && unanswered.has(mine) && told.params.seed !== mine; // saved, but this page never heard so
      if (!unsure) assert.equal(keeper.trouble, stored.has(mine) ? undefined : OVERTAKEN, `run ${run}: change ${mine}`);
      if (keeper.trouble) overtaken++; else taken++;
    }
  }
  assert(taken > 50 && overtaken > 50, `${taken} taken, ${overtaken} overtaken`);
});

// Motion as Home Assistant returns it: [room, from, to] in minutes after midnight, UTC.
const DAY = Date.UTC(2026, 6, 1) / 1000;
function history(home, days, offline = {}) {
  const out = {};
  for (const r of home.rooms.filter(room => room.motion)) {
    const rows = [{ s: 'off', lu: DAY - 86400 }];
    days.forEach((visits, d) => visits.filter(v => v[0] === r.id).forEach(([, a, b]) => rows.push({ s: 'on', lu: DAY + d * 86400 + a * 60 }, { s: 'off', lu: DAY + d * 86400 + b * 60 })));
    if (r.id in offline) rows.push({ s: 'unavailable', lu: offline[r.id] });
    out[r.motion] = rows.sort((a, b) => a.lu - b.lu);
  }
  return out;
}
const EVENING = [['a5', 1020, 1022], ['a2', 1022, 1060], ['a1', 1060, 1120], ['a5', 1121, 1122], ['a1', 1130, 1300], ['a5', 1301, 1302], ['a3', 1303, 1330]];

test('evenings are learned from the sensors, rooms without one are guessed or left out', () => {
  const home = flat(), q = Learner.query(home, DAY);
  assert.deepEqual(q.entity_ids, ['binary_sensor.living', 'binary_sensor.stove', 'binary_sensor.bed', 'binary_sensor.hall']);
  const found = Learner.learn(history(home, [EVENING, EVENING.slice(0, 1), EVENING]), DAY + 4 * 86400, 'UTC', home);
  assert.deepEqual([found.evenings.length, found.skipped, found.outages, found.silent], [2, 2, 0, []]);
  assert.deepEqual(found.guessed, ['a4'], 'eight minutes of silence after the hall were the bathroom');
  assert(found.evenings[0].some(([room]) => room === 'a4'));
  assert.deepEqual(found.evenings[0][0].slice(0, 2), ['a5', 1020 * 60]);
  const dark = Learner.learn(history(home, [EVENING, EVENING], { a2: DAY + 100000 }), DAY + 2 * 86400 + 43200, 'UTC', home);
  assert.deepEqual([dark.evenings.length, dark.outages, dark.silent], [1, 1, ['a2']]);
  assert.deepEqual(Learner.learn({}, DAY, 'UTC', home).silent, ['a1', 'a2', 'a3', 'a5']);
});

test('noise, a working bathroom sensor and a half recorded evening do not invent anything', () => {
  const home = flat(), learn = (visits, flatNow = home, offline = {}) => Learner.learn(history(flatNow, [visits], offline), DAY + 86400 + 43200, 'UTC', flatNow);
  const stays = visits => learn(visits).evenings[0].map(([room]) => room).join();
  assert.equal(stays([...EVENING, ['a2', 1200, 1200.1]]), stays(EVENING), 'six seconds are noise');
  assert.notEqual(stays([...EVENING, ['a2', 1200, 1201]]), stays(EVENING));
  const toBed = EVENING.map(v => v[0] === 'a3' ? ['a3', 1310, 1330] : v).filter(v => v[1] !== 1121);
  assert.deepEqual(learn(toBed).guessed, [], 'quiet before the bedroom is somebody lying there');
  const bath = flat(areas => { areas.find(a => a.id === 'a4').motion = 'binary_sensor.bath'; });
  assert.deepEqual(learn(EVENING, bath).guessed, [], 'the sensor saw nobody');
  assert.deepEqual([learn(EVENING, bath, { a4: DAY }).guessed, learn(EVENING, bath, { a4: DAY }).outages], [['a4'], 0], 'only the bathroom may be offline');
  const late = history(home, [EVENING]);
  for (const id of Object.keys(late)) late[id] = [{ s: 'off', lu: DAY + 960 * 60 }, ...late[id].slice(1)];
  const half = Learner.learn(late, DAY + 86400 + 43200, 'UTC', home);
  assert.deepEqual([half.evenings.length, half.outages, half.skipped], [0, 0, 0], 'recorded from four in the afternoon on');
});

test('an evening starts at three in the afternoon wherever the flat is', () => {
  const home = flat(), shift = { 'Pacific/Auckland': [12, 13], 'America/New_York': [-4, -5], 'Europe/Berlin': [2, 1] };
  const change = { 'Pacific/Auckland': Date.UTC(2026, 8, 27), 'America/New_York': Date.UTC(2026, 10, 1), 'Europe/Berlin': Date.UTC(2026, 9, 25) }; // the day on which the clocks change
  for (const [zone, [before, after]] of Object.entries(shift)) {
    for (const [days, hours] of [[-1, before], [0, after], [1, after]]) {
      const midnight = change[zone] / 1000 + days * 86400 - hours * 3600, moved = history(home, [EVENING]);
      for (const rows of Object.values(moved)) for (const r of rows) r.lu += midnight - DAY;
      const { evenings } = Learner.learn(moved, midnight + 86400 + 43200, zone, home);
      assert.deepEqual(evenings.map(e => e[0].slice(0, 2)), [['a5', 1020 * 60]], `${zone} ${days}`);
    }
  }
});

test('two sensors are enough for a small home', () => {
  const home = flat(areas => areas.forEach(a => { if (['a2', 'a3'].includes(a.id)) a.motion = ''; }));
  const learn = visits => Learner.learn(history(home, [visits]), DAY + 86400 + 43200, 'UTC', home).evenings.length;
  assert.equal(learn(EVENING), 1);
  assert.equal(learn(EVENING.filter(v => v[0] === 'a5')), 0);
});

const roomIn = (home, id) => home.rooms.find(r => r.id === id);
const commandsOf = (home, seed = 3) => Engine.run(home, params({ seed })).lamps.map(l => l.cmds);
// A home as it was stored before openings could be drawn.
const stored = home => ({ ...home, rooms: home.rooms.map(({ openings, ...r }) => structuredClone(r)) });
const START = { street: { kind: 'street', wall: 'left', at: 0.5 }, entrance: { kind: 'entrance', wall: 'bottom', at: 0.5 } };

test('a stored home without openings reads as it was drawn', () => {
  const home = stored(flat());
  assert.deepEqual(openingsOf(roomIn(home, 'a1')), [START.street]);
  assert.deepEqual(openingsOf(roomIn(home, 'a5')), [START.entrance]);
  assert.deepEqual(openingsOf(roomIn(home, 'a3')), []);
  assert.deepEqual(openingsOf({ window: true, door: true }), [START.street, START.entrance]);
  const room = { w: 45, h: 33 };
  assert.deepEqual([centre(room, START.street), openingLength(room, START.street)], [[0, 16.5], 0.44 * 33]);
  assert.deepEqual([centre(room, START.entrance), openingLength(room, START.entrance)], [[22.5, 33], 7]);
  assert.deepEqual(['left', 'top', 'right', 'bottom'].map(wall => centre(room, { wall, at: 0.2 })), [[0, 33 * 0.2], [45 * 0.2, 0], [45, 33 * 0.2], [45 * 0.2, 33]]);
  assert.deepEqual([openingLength(room, { kind: 'window', wall: 'top' }), openingLength(room, { kind: 'door', wall: 'top' })], [0.44 * 45, 7]);
  assert.deepEqual([wallLength(room, 'left'), wallLength(room, 'right'), wallLength(room, 'top'), wallLength(room, 'bottom')], [33, 33, 45, 45]);
});

test('openings are added, moved to the nearest wall and removed', () => {
  const home = flat(), room = roomIn(home, 'a3');
  assert.equal(addOpening(room, 'street'), 0);
  assert.equal(room.window, true);
  assert.deepEqual(['window', 'door', 'door', 'door'].map(kind => addOpening(room, kind)), [1, 2, 3, 4]);
  assert.deepEqual(room.openings.map(o => [o.kind, o.wall, o.at]), [['street', 'left', 0.5], ['window', 'top', 0.5], ['door', 'right', 0.5], ['door', 'bottom', 0.5], ['door', 'left', 3.5 / 33]]);
  addOpening(room, 'door', 'right');
  assert.equal(room.openings.at(-1).wall, 'right');
  moveOpening(room, 0, 'top', -3);
  assert.deepEqual(room.openings[0], { kind: 'street', wall: 'top', at: 0.22 });
  moveOpening(room, 2, 'left', 9);
  assert.deepEqual(room.openings[2], { kind: 'door', wall: 'left', at: 1 - 3.5 / 33 });
  assert.equal(room.openings[1].wall, 'top', 'the others stay');
  removeOpening(room, 0);
  assert(!('window' in room) && room.openings.length === 5 && room.openings[0].kind === 'window');
  // a new one is not put on top of another one
  for (const kinds of [['window', 'door', 'window', 'door', 'door', 'door', 'door'], ['door', 'door', 'door', 'door', 'window', 'door', 'door'], ['window', 'window', 'window', 'window', 'door', 'door', 'door', 'door']]) {
    const drawn = { w: 45, h: 33, openings: [] };
    for (const kind of kinds) addOpening(drawn, kind);
    const span = o => [-1, 1].map(side => o.at * wallLength(drawn, o.wall) + side * openingLength(drawn, o) / 2);
    for (const [i, a] of drawn.openings.entries()) for (const b of drawn.openings.slice(i + 1)) {
      // a window beside a door in the middle lacks a little
      assert(a.wall !== b.wall || span(a)[1] < span(b)[0] + 1 || span(b)[1] < span(a)[0] + 1, `${kinds}: ${JSON.stringify([a, b])}`);
    }
    addOpening(drawn, 'window', 'top');
    assert.equal(new Set(drawn.openings.map(o => `${o.wall} ${o.at}`)).size, kinds.length + 1, 'where there is no room left it is still in another place');
  }
  const hall = roomIn(home, 'a5');
  addOpening(hall, 'door');
  removeOpening(hall, 0);
  assert.deepEqual([hall.openings.map(o => o.kind), hall.door], [['entrance', 'door'], true], 'the entrance cannot be removed');
  const at = (x, y) => nearest({ w: 40, h: 20 }, x, y);
  assert.deepEqual([at(1, 5), at(10, 2), at(38, 15), at(30, 19)], [{ wall: 'left', at: 0.25 }, { wall: 'top', at: 0.25 }, { wall: 'right', at: 0.75 }, { wall: 'bottom', at: 0.75 }]);
  assert.deepEqual([at(-9, 10).wall, at(20, -9).wall, at(49, 10).wall, at(20, 29).wall], ['left', 'top', 'right', 'bottom'], 'also from outside');
  assert.deepEqual([at(70, 3).wall, at(-30, 17).wall, at(3, 50).wall, at(37, -30).wall], ['right', 'left', 'bottom', 'top'], 'not the line of a wall that ends far away');
});

test('the hub follows the entrance between halls, or if there is no hall', () => {
  const room = (id, use, door) => ({ id, use, ...(door ? { door } : {}) });
  assert.equal(hubOf([room('l', 'living', true), room('h', 'hall'), room('i', 'hall')]), 'h');
  assert.equal(hubOf([room('h', 'hall'), room('i', 'hall', true)]), 'i');
  assert.equal(hubOf([room('l', 'living'), room('k', 'kitchen', true)]), 'k');
  assert.equal(hubOf([room('l', 'living'), room('k', 'kitchen')]), 'l');
  const outside = [room('l', 'living', true), room('h', 'hall'), room('i', 'hall')];
  assert.deepEqual(['i', 'l', 'gone', undefined].map(was => hubOf(outside, was)), ['i', 'h', 'h', 'h'], 'without the entrance a hall stays the hub');
  assert.equal(hubOf([room('h', 'hall'), room('i', 'hall', true)], 'h'), 'i', 'the entrance wins');

  const oneHall = flat(), before = structuredClone(oneHall);
  const never = () => assert.fail('no new routine');
  assert.deepEqual(roomIn(oneHall, 'a5').openings, [START.entrance], 'a new home has it at the bottom of the hub');
  assert.equal(moveEntrance(oneHall, 'a1', never), false);
  assert.deepEqual([oneHall.hub, roomIn(oneHall, 'a1').door, roomIn(oneHall, 'a5').door, oneHall.routine], ['a5', true, undefined, before.routine]);
  assert.deepEqual(roomIn(oneHall, 'a1').openings, [START.street, START.entrance]);
  moveOpening(roomIn(oneHall, 'a1'), 1, 'top', 0.3);
  assert.equal(moveEntrance(oneHall, 'a1', never), false);
  assert.equal(roomIn(oneHall, 'a1').openings[1].wall, 'top', 'where it is already, it stays');
  moveEntrance(oneHall, 'a5', never);
  assert.deepEqual(roomIn(oneHall, 'a1').openings, [START.street], 'the rest of the room it left stays');
  assert.deepEqual(roomIn(oneHall, 'a5').openings, [START.entrance]);

  const two = flat(areas => Object.assign(areas.find(a => a.id === 'a6'), { on: true, use: 'hall' }));
  const noHall = flat(areas => { areas.find(a => a.id === 'a5').on = false; });
  for (const [home, to] of [[two, two.hub === 'a5' ? 'a6' : 'a5'], [noHall, noHall.hub === 'a2' ? 'a1' : 'a2']]) {
    const drawn = [];
    assert.equal(moveEntrance(home, to, (rooms, hub) => { drawn.push(hub); return routineFor(rooms, hub, seeded(2)); }), true);
    assert.deepEqual([home.hub, drawn], [to, [to]]);
    assert.deepEqual({ routine: home.routine, detours: home.detours }, routineFor(home.rooms, to, seeded(2)));
  }
  // the way over another room is no change
  for (const hall of ['a5', 'a6']) {
    moveEntrance(two, hall, routineFor);
    assert.equal(moveEntrance(two, 'a1', never), false);
    assert.equal(moveEntrance(two, hall, never), false);
    assert.equal(two.hub, hall);
  }
});

test('the answers of the form win over the drawing', () => {
  const before = flat(), living = roomIn(before, 'a1');
  moveOpening(living, 0, 'right', 0.3);
  addOpening(living, 'window');
  addOpening(living, 'door');
  resize(before, 'a1', 20, 16);
  const again = (change = () => {}, from = before) => { const areas = survey(fake(), ROUTES, from); change(areas); return buildHome(areas, from, seeded(9)); };
  const answer = (id, more) => areas => Object.assign(areas.find(a => a.id === id), more);
  const same = roomIn(again(), 'a1');
  assert.deepEqual([same.openings, same.w, same.h, same.x, same.spot], [living.openings, 20, 16, living.x, living.spot]);
  const off = roomIn(again(answer('a1', { window: false })), 'a1');
  assert.deepEqual([off.openings.map(o => o.kind), off.window], [['window', 'door'], undefined]);
  const on = roomIn(again(answer('a3', { window: true })), 'a3');
  assert.deepEqual([on.openings, on.window], [[START.street], true]);
  const without = again(answer('a5', { on: false }));
  assert.deepEqual(without.rooms.filter(r => r.door).map(r => r.id), [without.hub]);
  assert.deepEqual(roomIn(without, without.hub).openings.at(-1), START.entrance);
  const added = again(answer('a6', { on: true, use: 'hall' }), stored(before));
  assert.deepEqual([added.hub, added.rooms.filter(r => r.door).map(r => r.id)], ['a5', ['a5']]);
  // the entrance stays where it is, also in a room that is no hall and was never drawn
  const moved = flat();
  moveEntrance(moved, 'a1', () => ({}));
  for (const from of [moved, stored(moved)]) {
    const kept = again(undefined, from);
    assert.deepEqual(kept.rooms.filter(r => r.door).map(r => r.id), ['a1']);
    assert.deepEqual(roomIn(kept, 'a1').openings, [START.street, START.entrance], 'there is one entrance only');
  }
  // two halls: the one with the entrance is the hub
  for (const hall of ['a5', 'a6']) {
    const two = flat(areas => Object.assign(areas.find(a => a.id === 'a6'), { on: true, use: 'hall' }));
    moveEntrance(two, hall, routineFor);
    assert.equal(again(undefined, two).hub, hall);
    moveEntrance(two, 'a1', routineFor);
    const kept = again(areas => areas.reverse(), two);
    assert.deepEqual([kept.hub, kept.routine], [hall, two.routine], 'whatever the order of the rooms');
  }
  // lamps that are new in a small room lie inside
  const hass = fake(), small = flat();
  resize(small, 'a3', MIN.w, MIN.h);
  hass.entities['light.mirror'].area_id = 'a3';
  const lamp = buildHome(survey(hass, ROUTES, small), small, seeded(9)).lamps.find(l => l.entity_id === 'light.mirror');
  assert.deepEqual([lamp.room, lamp.x, lamp.y], ['a3', 13, 15]);
});

test('a room is resized within limits and takes its things along', () => {
  const home = flat(), start = structuredClone({ rooms: home.rooms, lamps: home.lamps }), room = roomIn(home, 'a1');
  addOpening(room, 'door', 'top');
  moveOpening(room, 1, 'top', 1);
  start.rooms = structuredClone(home.rooms);
  resize(home, 'a1', 0, 0, start);
  assert.deepEqual([room.w, room.h, room.spot], [MIN.w, MIN.h, [19, 15]]);
  assert(home.lamps.filter(l => l.room === 'a1').every(l => l.x >= 1 && l.x <= 19 && l.y >= 1 && l.y <= 15));
  assert.equal(room.openings[1].at, 1 - 3.5 / 20);
  assert.deepEqual(home.lamps.filter(l => l.room !== 'a1'), start.lamps.filter(l => l.room !== 'a1'));
  resize(home, 'a1', 45.4, 32.6, start);
  assert.deepEqual([home.rooms, home.lamps], [start.rooms, start.lamps], 'small and big again in one drag loses nothing');
  resize(home, 'a1', 999, 999);
  assert.deepEqual([room.w, room.h], [MAX.w, MAX.h]);
  assert.deepEqual([MIN, MAX], [{ w: 20, h: 16 }, { w: 120, h: 90 }]);
  const old = stored(flat());
  resize(old, 'a1', 20, 16);
  assert(!('openings' in roomIn(old, 'a1')), 'what was not drawn stays undrawn');
});

test('the plan is cut to its rooms', () => {
  const home = { rooms: [{ x: -5, y: 3, w: 20, h: 16 }, { x: 30, y: -7, w: 25, h: 20 }] };
  home.floor = { w: 1, h: 1 };
  trim(home);
  assert.deepEqual([home.rooms.map(r => [r.x, r.y]), home.floor], [[[0, 10], [35, 0]], { w: 60, h: 26 }]);
});

test('resizing, openings, moving up or down and trimming change no lamp command', () => {
  const home = flat();
  const before = commandsOf(home);
  assert(before.some(c => c.length));
  const same = what => { trim(home); assert.deepEqual(commandsOf(home), before, what); };
  resize(home, 'a1', 90, 60); same('bigger');
  resize(home, 'a1', 45, 33); same('as before');
  resize(home, 'a1', 20, 16); same('smaller, no lamp is pushed past another one');
  addOpening(roomIn(home, 'a3'), 'street'); same('a street window');
  addOpening(roomIn(home, 'a3'), 'door'); same('a door');
  moveOpening(roomIn(home, 'a3'), 0, 'top', 0.7); same('moved');
  removeOpening(roomIn(home, 'a3'), 0); same('removed');
  for (const room of home.rooms) { room.y -= 40 + home.rooms.indexOf(room) * 7; room.x -= 11; }
  same('up, down and everything to the side');
});

test('whatever is done to a plan, it stays a home', () => {
  for (const hallways of [0, 1, 2]) {
    const home = flat(areas => areas.forEach(a => { if (a.id === 'a6') Object.assign(a, { on: hallways === 2, use: 'hall' }); if (a.id === 'a5') a.on = hallways > 0; }));
    const random = seeded(11 + hallways), pick = list => list[Math.floor(random() * list.length)];
    const names = home.rooms.map(r => r.id);
    for (let step = 0; step < 400; step++) {
      const room = pick(home.rooms), openings = openingsOf(room), i = Math.floor(random() * openings.length);
      const what = pick(['add', 'move', 'remove', 'entrance', 'resize', 'trim']);
      if (what === 'add' && openings.length < 8) addOpening(room, pick(['street', 'window', 'door']));
      if (what === 'move' && openings.length) moveOpening(room, i, pick(['left', 'top', 'right', 'bottom']), random() * 2 - 0.5);
      if (what === 'remove' && openings.length) removeOpening(room, i);
      if (what === 'entrance') moveEntrance(home, room.id, (rooms, hub) => routineFor(rooms, hub, random));
      if (what === 'resize') resize(home, room.id, random() * 160 - 10, random() * 130 - 10);
      if (what === 'trim') { room.x += Math.floor(random() * 41) - 20; trim(home); }
      const where = `${what} ${step}`;
      assert.equal(home.rooms.filter(r => r.door).length, 1, where);
      assert.equal(home.hub, hubOf(home.rooms, home.hub), where);
      for (const r of home.rooms) {
        const list = openingsOf(r);
        assert.equal(r.window, list.some(o => o.kind === 'street') || undefined, where);
        assert.equal(r.door, list.some(o => o.kind === 'entrance') || undefined, where);
        assert(list.filter(o => o.kind === 'entrance').length < 2, where);
        for (const o of list) {
          const half = openingLength(r, o) / 2 / wallLength(r, o.wall);
          assert(o.at >= half - 1e-9 && o.at <= 1 - half + 1e-9, where);
        }
        assert(r.w >= MIN.w && r.w <= MAX.w && r.h >= MIN.h && r.h <= MAX.h && Number.isInteger(r.w) && Number.isInteger(r.h), where);
        assert(r.spot[0] >= 1 && r.spot[0] <= r.w - 1 && r.spot[1] >= 1 && r.spot[1] <= r.h - 1, where);
      }
      for (const l of home.lamps) { const r = roomIn(home, l.room); assert(l.x >= 1 && l.x <= r.w - 1 && l.y >= 1 && l.y <= r.h - 1, where); }
      assert([...home.routine, ...home.detours].every(s => names.includes(s.room)), where);
      if (step % 20 === 0) assert(Engine.run(home, params()).path.visits.length, where);
    }
  }
});

test('every text exists in both languages, with the same placeholders, and is used', () => {
  assert.deepEqual(Object.keys(TEXTS.de), Object.keys(TEXTS.en));
  const holes = text => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort();
  const www = new URL('../custom_components/vacation_light/www/', import.meta.url);
  const code = readdirSync(www).filter(f => f.endsWith('.js') && f !== 'i18n.js').map(f => readFileSync(new URL(f, www), 'utf8')).join('\n');
  for (const key of Object.keys(TEXTS.en)) {
    assert.deepEqual(holes(TEXTS.de[key]), holes(TEXTS.en[key]), key);
    assert(new RegExp(`['\`]${key}['\`]|\\b${key}:|\\bkey: '${key}'`).test(code) || /^why_|_text$/.test(key), `${key} is never used`);
  }
  for (const [, key] of code.matchAll(/\bt\('(\w+)'/g)) assert(key in TEXTS.en, key);
  assert.equal(translator('de-AT')('seed'), TEXTS.de.seed);
  assert.equal(translator('fr')('peak', { n: 3 }), 'max. 3');
});
