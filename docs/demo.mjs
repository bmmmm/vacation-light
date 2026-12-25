// Makes docs/demo.gif and docs/timeline.png: the real card in a browser, with an invented home and no Home Assistant.
//
//   CHROME=<browser binary> node docs/demo.mjs <folder with node_modules/puppeteer-core>
//
// Needs ffmpeg. The clock of the page is moved by hand, so every run gives the same pictures.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const docs = import.meta.dirname, www = join(docs, '../custom_components/vacation_light/www');
const puppeteer = createRequire(join(resolve(process.argv[2]), 'x.js'))('puppeteer-core');
const FPS = 12, SECONDS = 12, FROM = 18.1, TO = 23.5; // of the video; hours of the evening
const frames = mkdtempSync(join(tmpdir(), 'vl-demo-'));

const opening = (kind, wall, at = 0.5) => ({ kind, wall, at });
const room = (id, name, use, [x, y, w, h], spot, ...openings) => ({ id, name, use, x, y, w, h, spot, openings,
  ...(openings.some(o => o.kind === 'street') && { window: true }), ...(openings.some(o => o.kind === 'entrance') && { door: true }) });
const lamp = (id, name, room, x, y, shape = 'bulb', color = 'rgb') =>
  ({ entity_id: `light.${id}`, name, room, x, y, shape, color, kelvin: [2000, 6500], transition: true, share: 1, min_stay: 0 });
const home = {
  floor: { w: 96, h: 58 }, hub: 'hall',
  rooms: [
    room('living', 'Living room', 'living', [0, 0, 46, 29], [25, 18], opening('street', 'left'), opening('window', 'top')),
    room('kitchen', 'Kitchen', 'kitchen', [0, 29, 46, 29], [24, 15], opening('street', 'left')),
    room('hall', 'Hall', 'hall', [46, 21, 50, 16], [24, 8], opening('door', 'left', 0.25), opening('door', 'left', 0.75), opening('entrance', 'right')),
    room('bath', 'Bathroom', 'bath', [46, 0, 22, 21], [11, 13], opening('door', 'bottom')),
    room('study', 'Study', 'other', [68, 0, 28, 21], [14, 13], opening('window', 'right'), opening('door', 'bottom')),
    room('bedroom', 'Bedroom', 'bedroom', [46, 37, 50, 21], [26, 12], opening('window', 'right'), opening('door', 'top', 0.3)),
  ],
  lamps: [
    lamp('sofa', 'Sofa', 'living', 12, 22), lamp('shelf', 'Shelf', 'living', 34, 7, 'strip'),
    lamp('counter', 'Counter', 'kitchen', 28, 20, 'strip'), lamp('table', 'Table', 'kitchen', 12, 11, 'bulb', 'temp'),
    lamp('ceiling', 'Ceiling', 'hall', 24, 8, 'bulb', 'temp'), lamp('mirror', 'Mirror', 'bath', 11, 9, 'bulb', 'temp'),
    lamp('desk', 'Desk', 'study', 17, 9), lamp('bedside', 'Bedside', 'bedroom', 38, 11),
  ],
  routine: [['kitchen', 37], ['living', 64], ['study', 43], ['living', 88], ['bath', 17], ['bedroom', 26]].map(([room, min]) => ({ room, min })),
  detours: [{ room: 'kitchen', min: 7, weight: 4 }, { room: 'bath', min: 3, weight: 3 }],
};
const params = { seed: 7, start: 1080, bed: 1380 };

const page_ = `<!doctype html><html lang="en"><style>
  body { margin: 0; background: #fff; font-family: Roboto, "Helvetica Neue", Arial, sans-serif; -webkit-font-smoothing: antialiased;
    --primary-text-color: #212121; --secondary-text-color: #727272; --divider-color: #e0e0e0; --primary-color: #3f5bd8; }
</style><body><script type="module">import '/card.js';</script></body></html>`;
const chrome = await puppeteer.launch({ executablePath: process.env.CHROME, headless: true, userDataDir: join(frames, 'chrome') });
try {
  const page = await chrome.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', e => errors.push(e));
  // No server: the browser gets the page and the files of the card from here.
  await page.setRequestInterception(true);
  page.on('request', req => {
    const { pathname } = new URL(req.url());
    if (pathname === '/') return req.respond({ contentType: 'text/html', body: page_ });
    return pathname.endsWith('.js') ? req.respond({ contentType: 'text/javascript', body: readFileSync(join(www, basename(pathname))) }) : req.respond({ status: 404 });
  });
  await page.setViewport({ width: 860, height: 1400, deviceScaleFactor: 2 });
  await page.evaluateOnNewDocument(() => {
    let now = 0, waiting = [];
    performance.now = () => now;
    window.requestAnimationFrame = f => waiting.push(f);
    window.cancelAnimationFrame = () => { waiting = []; };
    window.step = ms => { now += ms; const due = waiting; waiting = []; due.forEach(f => f(now)); };
  });
  await page.goto('http://demo.invalid/');
  await page.evaluate(async (home, params) => {
    await customElements.whenDefined('vacation-light-card');
    const card = document.createElement('vacation-light-card');
    card.hass = {
      language: 'en', config: { time_zone: 'UTC' }, user: { is_admin: true }, areas: {}, devices: {},
      entities: Object.fromEntries(home.lamps.map(l => [l.entity_id, { entity_id: l.entity_id, platform: 'invented' }])),
      states: Object.fromEntries(home.lamps.map(l => [l.entity_id, { state: 'off', attributes: { friendly_name: l.name } }])),
      callWS: async () => ({ iot_class: 'local_push' }),
      connection: { addEventListener() {}, removeEventListener() {}, subscribeMessage: async tell => { tell({ setup: { home, params }, status: null }); return async () => {}; } },
    };
    document.body.append(card);
    window.card = card.shadowRoot;
  }, home, params);
  await page.waitForFunction(() => window.card.querySelector('#plan [data-lamp]'), { polling: 50, timeout: 5000 });

  // Put the evening at an hour with a click into the timeline, as a person would.
  const seek = hour => page.evaluate(hour => {
    const slider = window.card.querySelector('#track'), box = slider.getBoundingClientRect();
    const [low, high] = ['min', 'max'].map(k => Number(slider.getAttribute(`aria-value${k}`)));
    const at = { clientX: box.left + box.width * (hour * 3600 - low) / (high - low), clientY: box.top + 40, pointerId: 1, bubbles: true };
    slider.setPointerCapture = () => {};
    slider.dispatchEvent(new PointerEvent('pointerdown', at));
    slider.dispatchEvent(new PointerEvent('pointerup', at));
  }, hour);
  const clock = () => page.$eval('pierce/#clock', n => n.textContent);
  const press = () => page.evaluate(() => window.card.querySelector('#play').click());
  const playing = await page.$eval('pierce/#play', n => n.textContent === 'Pause');
  if (playing) await press();

  await seek(21.2);
  const box = await page.evaluate(() => {
    const night = window.card.querySelector('.night').getBoundingClientRect(), score = window.card.querySelector('.score').getBoundingClientRect();
    return { x: night.left, y: score.top - 12, width: night.width, height: score.height + 24 };
  });
  await page.screenshot({ path: join(docs, 'timeline.png'), clip: box });
  console.log('timeline.png at', await clock());

  await seek(FROM);
  await page.evaluate(() => { const s = window.card.querySelector('#speed'); s.value = '900'; s.dispatchEvent(new Event('change')); });
  await press();
  const clip = await page.evaluate(() => {
    for (const id of ['arrange', 'caption']) window.card.getElementById(id).style.visibility = 'hidden';
    const a = window.card.querySelector('.night').getBoundingClientRect(), b = window.card.querySelector('#plan').getBoundingClientRect();
    return { x: a.left, y: a.top, width: a.width, height: b.bottom - a.top + 14 };
  });
  const count = FPS * SECONDS, total = (TO - FROM) * 3600 / 900 * 1000; // ms of the page at 15 min per second
  for (let i = 0; i < count; i++) {
    await page.screenshot({ path: join(frames, `${String(i).padStart(4, '0')}.png`), clip });
    if (!i || i === count - 1) console.log('frame', i, 'at', await clock());
    for (let k = 0; k < 4; k++) await page.evaluate(ms => window.step(ms), total / count / 4);
  }
  if (errors.length) throw errors[0];
} finally {
  await chrome.close();
}
execFileSync('ffmpeg', ['-v', 'error', '-y', '-framerate', String(FPS), '-i', join(frames, '%04d.png'), '-vf',
  'scale=720:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=full[p];[b][p]paletteuse=dither=bayer:bayer_scale=4',
  join(docs, 'demo.gif')]);
console.log('frames:', frames);
