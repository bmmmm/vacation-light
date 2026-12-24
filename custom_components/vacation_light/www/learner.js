// Motion history from Home Assistant -> evenings of [room, from, to]. No DOM, nothing is kept.
// Times are seconds after midnight, as in the engine.
export const Learner = (() => {
  const FROM = 54000, LENGTH = 39600; // 15:00 to 02:00
  const BLIP = 8; // shorter than this is sensor noise, not a visit
  const GUESS_MIN = 60, GUESS_MAX = 1800; // quiet after the hub: shorter is the hub, longer is out
  const STILL_MAX = 2700, LINGER = 600; // sitting still in a room; how long it stays occupied after that
  const SENSORS = 3; // evenings with movement in fewer rooms are left out, unless there are fewer sensors
  const OUTAGE = 3600; // a sensor silent for longer makes the evening useless: offline looks like quiet

  const sensed = home => home.rooms.filter(r => r.motion);

  // Read-only. The recorder keeps about ten days; asking for more does no harm.
  const query = (home, now) => ({
    type: 'history/history_during_period', start_time: new Date((now - 60 * 86400) * 1000).toISOString(), end_time: new Date(now * 1000).toISOString(),
    entity_ids: sensed(home).map(r => r.motion), minimal_response: true, no_attributes: true, significant_changes_only: false,
  });

  // The clock on the wall of the flat, as if it were UTC. The browser may be in another time zone.
  function wall(t, zone) {
    const p = {}, parts = { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' };
    for (const { type, value } of new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', ...parts }).formatToParts(t * 1000)) p[type] = +value;
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000;
  }
  function opening(day, zone) { // 15:00 in the flat
    const goal = day * 86400 + FROM;
    let t = goal;
    for (let i = 0; i < 2; i++) t -= wall(t, zone) - goal; // twice: far from UTC the clocks may change in between
    return t;
  }

  const join = (way, room, from, to) => {
    const last = way[way.length - 1];
    if (last && last.room === room) last.to = to; else way.push({ room, from, to });
  };
  // One person's way: the room that reported last wins, noise is dropped, null is quiet.
  function occupied(on, begin, end) {
    const near = on.filter(s => s.to > begin && s.from < end).map(s => ({ room: s.room, from: Math.max(s.from, begin), to: Math.min(s.to, end) }));
    near.sort((a, b) => a.from - b.from || (a.room < b.room ? -1 : 1));
    const cuts = [...new Set(near.flatMap(s => [s.from, s.to]))].sort((a, b) => a - b);
    const raw = [], way = [];
    cuts.slice(1).forEach((to, i) => join(raw, near.findLast(s => s.from <= cuts[i] && cuts[i] < s.to)?.room ?? null, cuts[i], to));
    for (const { room, from, to } of raw) join(way, room && to - from < BLIP ? way[way.length - 1]?.room ?? null : room, from, to);
    while (way.length && !way[0].room) way.shift();
    return way;
  }

  // Quiet means: sitting still, in the "guess" room while its sensor is not working, or out.
  // Quiet after the hub counts as that room, except before the "stay" room: someone may lie there.
  // seen: when the sensor of the "guess" room worked; nothing is guessed then.
  function fillQuiet(way, end, seen, hub, guess, stay) {
    const tail = way[way.length - 1], all = tail?.room ? [...way, { room: null, from: tail.to, to: tail.to + LINGER }] : way;
    const visits = [];
    let guessed = 0;
    all.forEach(({ room, from, to }, i) => {
      const last = visits[visits.length - 1], quiet = to - from, final = i === all.length - 1;
      if (room) {
        if (last?.room === room && from <= last.to) last.to = to; else visits.push({ room, from, to });
      } else if (last.room === hub && quiet >= GUESS_MIN) {
        const blind = !seen.some(s => s.from < to && s.to > from);
        if (guess && blind && !final && quiet <= GUESS_MAX && all[i + 1].room !== stay) { visits.push({ room: guess, from, to }); guessed++; }
        else last.to = from + GUESS_MIN;
      } else last.to = quiet <= STILL_MAX && !final ? to : from + Math.min(quiet, LINGER);
    });
    for (const v of visits) v.to = Math.min(v.to, end);
    return { visits, guessed };
  }

  // evenings and guessed are what the simulator plays; the rest only counts what was left out.
  function learn(history, now, zone, home) {
    const rooms = sensed(home), enough = Math.max(2, Math.min(SENSORS, rooms.length));
    const spans = rooms.flatMap(({ id, motion }) => {
      const rows = (history[motion] || []).map(r => ({ state: r.s, at: r.lc || r.lu }));
      return rows.map(({ state, at }, i) => ({ room: id, state, from: at, to: rows[i + 1]?.at ?? now }));
    });
    const [guess, stay] = ['guess', 'stay'].map(q => home.rooms.find(r => r.quiet === q)?.id);
    const found = { guessed: [], evenings: [], guesses: [], skipped: 0, outages: 0, silent: [] }; // silent: rooms without a usable sensor
    if (!spans.length) return { ...found, silent: rooms.map(r => r.id) };
    const first = spans.reduce((t, s) => Math.min(t, s.from), Infinity), on = spans.filter(s => s.state === 'on');
    for (let day = Math.floor(wall(first, zone) / 86400); opening(day, zone) + LENGTH <= now; day++) {
      const begin = opening(day, zone), end = begin + LENGTH;
      if (begin < first) continue; // only partly recorded
      const seen = room => spans.filter(s => s.room === room && ['on', 'off'].includes(s.state) && s.from < end && s.to > begin);
      const known = room => seen(room).reduce((sum, s) => sum + Math.min(s.to, end) - Math.max(s.from, begin), 0);
      const silent = rooms.map(r => r.id).filter(id => id !== guess && known(id) < LENGTH - OUTAGE);
      if (silent.length) { found.outages++; found.silent = [...new Set([...found.silent, ...silent])]; continue; }
      const way = occupied(on, begin, end);
      if (new Set(way.filter(v => v.room).map(v => v.room)).size < enough) { found.skipped++; continue; } // nobody at home, or hardly; guesses do not count
      const { visits, guessed } = fillQuiet(way, end, seen(guess), home.hub, guess, stay);
      found.evenings.push(visits.map(v => [v.room, Math.round(v.from - begin) + FROM, Math.round(v.to - begin) + FROM]).filter(([, a, b]) => b > a));
      found.guesses.push(guessed);
    }
    if (found.guesses.some(n => n > 0)) found.guessed.push(guess);
    return found;
  }
  return { query, learn };
})();
