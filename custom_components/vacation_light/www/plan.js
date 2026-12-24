// What people draw on the floor plan: openings, the entrance and the size of rooms. No DOM.
export const WALLS = ['left', 'top', 'right', 'bottom'];
export const MIN = { w: 20, h: 16 }, MAX = { w: 120, h: 90 }; // of a room
const DOOR = 7, WINDOW = 0.44; // a door is this long, a window takes this share of its wall

const within = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const upright = wall => wall === 'left' || wall === 'right';
export const wallLength = (room, wall) => upright(wall) ? room.h : room.w;
export const openingLength = (room, { kind, wall }) => kind === 'door' || kind === 'entrance' ? DOOR : WINDOW * wallLength(room, wall);
export const centre = (room, { wall, at }) => ({ left: [0, at * room.h], top: [at * room.w, 0], right: [room.w, at * room.h], bottom: [at * room.w, room.h] })[wall];
// The opening pushed back onto its wall, if it sticks out over a corner.
function seated(room, opening) {
  const half = openingLength(room, opening) / 2 / wallLength(room, opening.wall);
  return { ...opening, at: within(opening.at, half, 1 - half) };
}

// A room that was stored before openings could be drawn has its two answers only.
export const openingsOf = room => room.openings ?? [
  ...(room.window ? [{ kind: 'street', wall: 'left', at: 0.5 }] : []),
  ...(room.door ? [{ kind: 'entrance', wall: 'bottom', at: 0.5 }] : []),
];
// The engine, the form and the texts ask "window" and "door", so these always follow from the openings.
export function put(room, openings) {
  room.openings = openings;
  for (const [flag, kind] of [['window', 'street'], ['door', 'entrance']]) {
    if (openings.some(o => o.kind === kind)) room[flag] = true; else delete room[flag];
  }
}

// Without a wall it goes to one with the fewest, there beside what it has as far as there is room. Returns its place in the list.
export function addOpening(room, kind, wall) {
  const openings = openingsOf(room), on = w => openings.filter(o => o.wall === w), fewest = Math.min(...WALLS.map(w => on(w).length));
  const gap = o => Math.min(2, ...on(o.wall).map(other => // 2 is wide enough
    Math.abs(o.at - other.at) * wallLength(room, o.wall) - (openingLength(room, o) + openingLength(room, other)) / 2));
  const places = (wall ? [wall] : WALLS.filter(w => on(w).length === fewest))
    .flatMap(w => [0.5, 0.2, 0.8, 0, 1].map(at => seated(room, { kind, wall: w, at })));
  put(room, [...openings, places.reduce((best, o) => gap(o) > gap(best) ? o : best)]);
  return openings.length;
}
export const moveOpening = (room, index, wall, at) => put(room, openingsOf(room).map((o, i) => i === index ? seated(room, { ...o, wall, at }) : o));
// The entrance can be moved, but not removed.
export const removeOpening = (room, index) => put(room, openingsOf(room).filter((o, i) => i !== index || o.kind === 'entrance'));

// The wall that takes an opening dragged to x, y in its room. Outside the room a wall ends at its corners.
export function nearest(room, x, y) {
  const beyondX = x - within(x, 0, room.w), beyondY = y - within(y, 0, room.h);
  const away = { left: Math.hypot(x, beyondY), top: Math.hypot(beyondX, y), right: Math.hypot(room.w - x, beyondY), bottom: Math.hypot(beyondX, room.h - y) };
  const wall = WALLS.reduce((best, w) => away[w] < away[best] ? w : best);
  return { wall, at: (upright(wall) ? y : x) / wallLength(room, wall) };
}

// The room every way leads through: a hall, if there is one. The entrance decides between several, else it stays as it was.
export function hubOf(rooms, before) {
  const halls = rooms.filter(r => r.use === 'hall'), among = halls.length ? halls : rooms;
  return (among.find(r => r.door) || among.find(r => r.id === before) || among[0]).id;
}
// draw(rooms, hub) makes up a new routine. It is needed if the ways lead through another room now: true then.
export function moveEntrance(home, id, draw) {
  const from = home.rooms.find(r => r.door), to = home.rooms.find(r => r.id === id);
  if (from === to) return false;
  put(from, openingsOf(from).filter(o => o.kind !== 'entrance'));
  addOpening(to, 'entrance', 'bottom');
  const hub = hubOf(home.rooms, home.hub);
  if (hub === home.hub) return false;
  Object.assign(home, { hub }, draw(home.rooms, hub));
  return true;
}

// from: rooms and lamps as they were when a drag began, so dragging small and big again loses nothing.
export function resize(home, id, w, h, from = home) {
  const room = home.rooms.find(r => r.id === id), was = from.rooms.find(r => r.id === id);
  room.w = within(Math.round(w), MIN.w, MAX.w);
  room.h = within(Math.round(h), MIN.h, MAX.h);
  const inside = (x, y) => [within(x, 1, room.w - 1), within(y, 1, room.h - 1)];
  room.spot = inside(...was.spot);
  home.lamps.forEach((l, i) => { if (l.room === id) [l.x, l.y] = inside(from.lamps[i].x, from.lamps[i].y); });
  if (was.openings) put(room, was.openings.map(o => seated(room, o)));
}

// Cut the plan to its rooms: the leftmost one is at 0, the topmost one as well.
export function trim(home) {
  const { rooms } = home, x = Math.min(...rooms.map(r => r.x)), y = Math.min(...rooms.map(r => r.y));
  for (const r of rooms) { r.x -= x; r.y -= y; }
  home.floor = { w: Math.max(...rooms.map(r => r.x + r.w)), h: Math.max(...rooms.map(r => r.y + r.h)) };
}
