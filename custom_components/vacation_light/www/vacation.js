// The rules of a vacation: which plan may go to Home Assistant, and what never leaves the browser. No DOM.
import { Engine } from './engine.js';

export const MAX_NIGHTS = 60, MAX_BYTES = 3.5e6; // what the player takes, and what fits into one message
export const MIN_RANDOM = 0.4; // a plan from real evenings must not contain their real times
const COMMAND = 30; // bytes of one command, roughly
const DAY = 86400e3;
const KEPT = ['floor', 'hub', 'rooms', 'lamps', 'routine', 'detours'];

// The date in the flat. The browser may be in another time zone.
export const today = (zone, now = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
export const later = (date, days) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);
// Every date from first to last, or none if the player would not take them.
export function datesBetween(first, last, day) {
  const count = Math.round((Date.parse(last) - Date.parse(first)) / DAY) + 1;
  return count <= MAX_NIGHTS && first >= day ? Array.from({ length: count }, (_, i) => later(first, i)) : [];
}

// Chance for real evenings that nobody can calculate again: every value is drawn once and only this window knows it.
export function secretChance(draw = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32) {
  const drawn = new Map();
  return key => {
    if (!drawn.has(key)) drawn.set(key, []);
    const values = drawn.get(key);
    let i = 0;
    return () => values[i++] ??= draw();
  };
}
// Whether the evening on screen is a real one.
export const follows = (home, params) => !!home.recorded && params.motion.amount > 0;
// What Home Assistant may keep. Real evenings are not on the list.
export const keepable = (home, params) => ({ home: Object.fromEntries(KEPT.map(key => [key, home[key]])), params });

// What speaks against a start, as keys of the texts. total: commands of the evening on screen.
export function obstacles({ home, params, total, dates, reading, offline }) {
  const playing = home.lamps.filter(l => !l.muted), found = [];
  if (!playing.length) found.push('vacation_lamps');
  else if (playing.every(offline)) found.push('vacation_unreachable');
  else if (!total) found.push('vacation_dark');
  if (!dates.length) found.push('vacation_dates');
  if (reading) found.push('vacation_reading');
  if (follows(home, params) && params.motion.random < MIN_RANDOM) found.push('vacation_random');
  if (total * COMMAND * dates.length > MAX_BYTES) found.push('vacation_big');
  return found;
}
// The plan for Home Assistant, or the key of the text that says why there is none.
export function draft(home, params, dates) {
  const plan = Engine.plan(home, params, dates);
  if (plan.nights.some(n => !n.commands.length)) return { problem: 'vacation_dark' };
  return JSON.stringify(plan).length > MAX_BYTES ? { problem: 'vacation_big' } : { plan };
}

// Home Assistant's errors come as an answer, as a message with an answer in it, or as a bare number. 3: connection lost.
// Its commands are unknown until the integration has been loaded.
const REASONS = { 3: 'lost', evening_over: 'over', unknown_command: 'not_running', invalid_format: 'not_accepted', unauthorized: 'not_allowed', timeout: 'too_slow' };
export function reason(err, t) {
  const { code, message, translation_key, problem } = err?.error || err || {};
  if (problem) return problem; // from the card itself, in the language of the card
  const key = translation_key === 'not_running' ? translation_key : REASONS[code ?? err];
  return key ? t(key) : t('unexpected', { error: message || String(code ?? err) });
}
