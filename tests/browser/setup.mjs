// Clean setup of Vacation Light in throwaway Home Assistants: one empty instance per home,
// clicked through like a person would, judged by what Home Assistant really stored and did.
// Started by run.sh, which provides VL_WORK, VL_VENV and VL_CHROME.
import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, cpSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer-core';

const { VL_WORK: WORK, VL_VENV: VENV, VL_CHROME: CHROME } = process.env;
const ZONE = 'Europe/Berlin';
const DOMAIN = 'vacation_light';
const MACOS = process.platform === 'darwin';
// macOS: start() puts Home Assistant into a sandbox. Elsewhere this script must have no network itself.
if (!MACOS && Object.keys(networkInterfaces()).some(name => name !== 'lo')) {
  console.error('setup.mjs: there is a network here, start this through run.sh');
  process.exit(2);
}

/* ---------- the homes: one entry each ---------- */
// lamps: abilities. use: what the form should guess from the name. window: ticked as visible from the street.
const room = (name, use, lamps = [], extra = {}) => ({ name, use, lamps, ...extra });
const ORDINARY = [
  room('Flur', 'hall', ['bright', 'onoff'], { motion: true }),
  room('Wohnzimmer', 'living', ['color', 'temp'], { motion: true, window: true }),
  room('Küche', 'kitchen', ['temp', 'bright'], { motion: true }),
  room('Schlafzimmer', 'bedroom', ['color', 'bright']),
  room('Bad', 'bath', ['temp', 'onoff']),
];
const HOMES = [
  { id: 'ordinary', rooms: ORDINARY },
  // Two areas, one lamp, no hall.
  { id: 'tiny', rooms: [room('Zimmer', 'other', ['bright']), room('Küche', 'kitchen')] },
  // The same, but the second area has a motion sensor, so that the form can offer it.
  { id: 'tiny-sensor', rooms: [room('Zimmer', 'other', ['bright'], { window: true }), room('Küche', 'kitchen', [], { motion: true })] },
  {
    id: 'odd',
    rooms: [
      room('Flur', 'hall', ['bright'], { motion: true }),
      room('Diele', 'hall', ['onoff']),
      room('Oma\'s "blaues" Zimmer <b>fett</b> 🛋️', 'other', ['color'], { window: true }),
      room('Wohnzimmer', 'living', ['color', 'temp'], { window: true, group: true }),
      room('Küche', 'kitchen', ['temp'], { motion: true }),
      room('Schlafzimmer', 'bedroom', ['bright']),
      room('Kinderzimmer', 'other', ['color']),
      room('Büro', 'other', ['temp']),
      room('Esszimmer', 'other', ['bright']),
      room('Gäste-WC', 'bath', ['onoff']),
      room('Gästebad', 'bath', ['temp']),
      room('Ankleide', 'other', ['bright']),
      room('Abstellraum hinter der großen Treppe', 'other', ['onoff'], { unavailable: true }),
      room('Balkon', 'other'),
    ],
    loose: ['temp'], // a lamp that has no area
  },
  // Set up with the component of an older version (environment OLD), which is then replaced.
  { id: 'upgrade', rooms: ORDINARY, old: true, only: 'abo' },
  // No area with a lamp. The areas that the onboarding creates stay, as in a really empty Home Assistant.
  { id: 'nothing', keepAreas: true, rooms: [room('Flur', 'hall', [], { motion: true })], loose: ['color'] },
];

/* ---------- results ---------- */
const results = new Map(); // home -> step -> failures
const notes = [];
const sleep = ms => new Promise(done => setTimeout(done, ms));

async function until(what, probe, ms = 15000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { const value = await probe(); if (value) return value; } catch (err) { last = err; }
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms: ${what}${last ? ` (${last.message})` : ''}`);
    await sleep(150);
  }
}

const freePort = () => new Promise((done, fail) => {
  const server = createServer().on('error', fail).listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => done(port));
  });
});

// The complaints in a piece of the log. A record starts with its time, and a traceback belongs to it.
function complaints(text, restarted) {
  const found = [], brands = [];
  for (const record of text.split(/^(?=\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/m)) {
    // A restart closes the websocket of the open pages while Home Assistant still writes to them.
    if (restarted && record.includes('Cannot write to closing transport')) continue;
    // A library for camera pictures that not every Linux has; nothing here uses a camera.
    if (!MACOS && record.includes('Error loading libturbojpeg')) continue;
    for (const line of record.split('\n')) {
      if (/We found a custom integration/.test(line)) continue;
      // The test itself asks as the guest for what only administrators may do; Home Assistant logs each refusal.
      if (/Unauthorized \(unauthorized\) Gast from 127\.0\.0\.1 \(node\)/.test(line)) continue;
      // Brand pictures come from the internet, which this instance cannot reach.
      if (/brands\.home-assistant\.io|components\.brands/.test(line)) { brands.push(line); continue; }
      if (/\b(ERROR|CRITICAL)\b|^Traceback/.test(line) || (/\bWARNING\b/.test(line) && /vacation/i.test(line))) found.push(line);
    }
  }
  return { found, brands };
}

/* ---------- one throwaway Home Assistant ---------- */
class Instance {
  constructor(home) {
    this.home = home;
    this.dir = join(WORK, home.id);
    this.config = join(this.dir, 'config');
    this.shots = join(this.dir, 'shots');
    this.log = join(this.dir, 'ha.log');
    this.problems = []; // console errors and failed requests, until a step collects them
    this.logRead = 0;
    this.fails = null;
  }

  check(ok, message) {
    if (!ok) { this.fails.push(message); console.log(`  [${this.home.id}] FAIL ${message}`); }
    return !!ok;
  }

  async prepare() {
    this.port = await freePort();
    this.base = `http://127.0.0.1:${this.port}`;
    mkdirSync(join(this.config, '.storage'), { recursive: true });
    mkdirSync(this.shots);
    if (this.home.old && !process.env.OLD) throw new Error('the upgrade home needs OLD=<component of the older version>');
    cpSync(this.home.old ? process.env.OLD : join(WORK, 'component'), join(this.config, 'custom_components', DOMAIN), { recursive: true });
    cpSync(join(WORK, 'invented'), join(this.config, 'custom_components', 'invented'), { recursive: true });

    this.devices = [];
    let n = 0;
    const lamp = (r, kind, extra = {}) => this.devices.push({ id: `lamp_${++n}`, name: `${kind} ${n}`, kind, room: r, ...extra });
    this.home.rooms.forEach(r => {
      r.lamps.forEach(kind => lamp(r.name, kind, { unavailable: r.unavailable }));
      if (r.motion) this.devices.push({ id: `motion_${++n}`, name: `Bewegung ${n}`, kind: 'motion', room: r.name });
    });
    (this.home.loose || []).forEach(kind => lamp(null, kind));
    writeFileSync(join(this.config, 'invented.json'), JSON.stringify(this.devices));
    const grouped = this.home.rooms.find(r => r.group);
    const members = grouped ? this.devices.filter(d => d.room === grouped.name && d.kind !== 'motion').map(d => `light.${d.id}`) : [];
    writeFileSync(join(this.config, 'configuration.yaml'), [
      'homeassistant:', '  name: Testheim', `  time_zone: ${ZONE}`, '  unit_system: metric', '  currency: EUR', '  country: DE', '  language: en',
      '  latitude: 52.0', '  longitude: 10.0', '  elevation: 0',
      'http:', '  server_host: 127.0.0.1', `  server_port: ${this.port}`,
      'frontend:', 'api:', 'websocket_api:', 'config:', 'history:',
      'recorder:', `  db_url: "sqlite:///${join(this.config, 'history.db')}"`,
      'logger:', '  default: warning', '  logs:', '    homeassistant.setup: info',
      ...(members.length ? ['light:', '  - platform: group', '    name: Gruppe', '    unique_id: gruppe', '    entities:', ...members.map(id => `      - ${id}`)] : []),
      '',
    ].join('\n'));
    // Finishing the "core config" step would set up weather, radio and speech integrations, which call the internet.
    writeFileSync(join(this.config, '.storage', 'onboarding'),
      JSON.stringify({ version: 4, minor_version: 1, key: 'onboarding', data: { done: ['core_config'] } }));
    // Nothing that this Home Assistant sends can leave the machine, discovery by multicast included.
    this.profile = join(this.dir, 'offline.sb');
    writeFileSync(this.profile, '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))');
  }

  async start() {
    const out = openSync(this.log, 'a');
    const command = [join(VENV, 'bin', 'hass'), '--skip-pip', '--log-no-color', '-c', this.config];
    if (MACOS) command.unshift('/usr/bin/sandbox-exec', '-f', this.profile);
    this.ha = spawn(command[0], command.slice(1), { cwd: this.dir, stdio: ['ignore', out, out] });
    closeSync(out);
    this.pidFile = join(WORK, 'pids', `ha-${this.home.id}`);
    writeFileSync(this.pidFile, String(this.ha.pid));
    this.exited = new Promise(done => this.ha.on('exit', (code, signal) => done(code ?? signal)));
    await until('Home Assistant answers', async () => {
      if (this.ha.exitCode !== null) throw new Error(`Home Assistant ended with ${this.ha.exitCode}, see ${this.log}`);
      return (await fetch(`${this.base}/api/onboarding`)).status < 500;
    }, 90000);
    if (this.token) await this.connect();
  }

  async connect() {
    this.ws?.close();
    this.ws = await Socket.open(this.base, this.token);
    await until('Home Assistant is running', async () => (await this.ws.call({ type: 'get_config' })).state === 'RUNNING', 90000);
  }

  async stop() {
    this.ws?.close();
    this.ws = null;
    if (!this.ha) return;
    this.ha.kill('SIGTERM');
    const code = await Promise.race([this.exited, sleep(60000).then(() => 'hangs')]);
    if (code === 'hangs') { this.ha.kill('SIGKILL'); await this.exited; throw new Error('Home Assistant did not stop within 60 s'); }
    unlinkSync(this.pidFile);
    this.ha = null;
  }

  async restart() {
    this.restarting = this.restarted = true;
    await this.stop();
    const sent = this.commands().length; // whatever comes after these was sent by the new process
    await this.start();
    await sleep(300);
    this.restarting = false;
    return sent;
  }

  async post(path, body, token, form) {
    const res = await fetch(this.base + path, {
      method: 'POST',
      headers: { ...(form ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: form ? new URLSearchParams(body) : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${path}: ${res.status} ${JSON.stringify(data)}`);
    return data;
  }

  async tokens(code) {
    const clientId = `${this.base}/`;
    const t = await this.post('/auth/token', { grant_type: 'authorization_code', code, client_id: clientId }, null, true);
    return { ...t, hassUrl: this.base, clientId, expires: Date.now() + t.expires_in * 1000 };
  }

  // Onboarding, areas, lamps and a second user who does not manage Home Assistant.
  async furnish() {
    const clientId = `${this.base}/`, password = 'invented-password';
    const { auth_code } = await this.post('/api/onboarding/users', { name: 'Testperson', username: 'testperson', password, client_id: clientId, language: 'en' });
    this.admin = await this.tokens(auth_code);
    this.token = this.admin.access_token;
    await this.post('/api/onboarding/analytics', {}, this.token);
    await this.post('/api/onboarding/integration', { client_id: clientId, redirect_uri: clientId }, this.token);
    await this.connect();
    // Home Assistant takes the http block of the YAML file as a new setting that somebody has to confirm.
    await this.ws.call({ type: 'http/config/promote' }).catch(err => notes.push(err.message));

    await this.post('/api/config/config_entries/flow', { handler: 'invented' }, this.token);
    await until('invented lamps', async () => (await this.ws.call({ type: 'get_states' })).filter(s => /^(light\.lamp|binary_sensor\.motion)_/.test(s.entity_id)).length === this.devices.length);
    if (!this.home.keepAreas) for (const a of await this.ws.call({ type: 'config/area_registry/list' })) await this.ws.call({ type: 'config/area_registry/delete', area_id: a.area_id });
    const areas = new Map((await this.ws.call({ type: 'config/area_registry/list' })).map(a => [a.name, a.area_id]));
    for (const r of this.home.rooms) if (!areas.has(r.name)) areas.set(r.name, (await this.ws.call({ type: 'config/area_registry/create', name: r.name })).area_id);
    this.areas = areas;
    const registry = await this.ws.call({ type: 'config/device_registry/list' });
    for (const d of this.devices) {
      if (!d.room) continue;
      const device = registry.find(x => x.identifiers.some(([domain, id]) => domain === 'invented' && id === d.id));
      await this.ws.call({ type: 'config/device_registry/update', device_id: device.id, area_id: areas.get(d.room) });
    }
    const grouped = this.home.rooms.find(r => r.group);
    if (grouped) await this.ws.call({ type: 'config/entity_registry/update', entity_id: 'light.gruppe', area_id: areas.get(grouped.name) });

    const { user } = await this.ws.call({ type: 'config/auth/create', name: 'Gast', group_ids: ['system-users'] });
    await this.ws.call({ type: 'config/auth_provider/homeassistant/create', user_id: user.id, username: 'gast', password });
    const flow = await this.post('/auth/login_flow', { client_id: clientId, handler: ['homeassistant', null], redirect_uri: clientId });
    const done = await this.post(`/auth/login_flow/${flow.flow_id}`, { username: 'gast', password, client_id: clientId });
    this.guest = await this.tokens(done.result);

    await this.ws.call({ type: 'lovelace/dashboards/create', url_path: 'vl-test', title: 'Urlaub', require_admin: false, show_in_sidebar: true });
    await this.ws.call({ type: 'lovelace/config/save', url_path: 'vl-test', config: { views: [{ title: 'Karte', type: 'panel', cards: [] }] } });
  }

  /* what Home Assistant has */
  files() { return readdirSync(join(this.config, '.storage')).filter(f => f.startsWith(`${DOMAIN}.`)).sort(); }
  stored(what) {
    const path = join(this.config, '.storage', `${DOMAIN}.${what}`);
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).data : null;
  }
  async states() { return new Map((await this.ws.call({ type: 'get_states' })).map(s => [s.entity_id, s])); }
  async entries() { return (await this.ws.call({ type: 'config_entries/get' })).filter(e => e.domain === DOMAIN); }
  commands() {
    const path = join(this.config, 'invented_commands.jsonl');
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(JSON.parse) : [];
  }
  subscribed() { return this.ws.first({ type: `${DOMAIN}/subscribe` }); }

  /* the browser */
  async browser() {
    this.chrome = await puppeteer.launch({
      executablePath: CHROME, headless: true, userDataDir: join(this.dir, 'chrome'),
      args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--disable-background-networking', '--no-first-run', '--lang=en-US',
        '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
      protocolTimeout: 60000,
    });
    writeFileSync(join(WORK, 'pids', `chrome-${this.home.id}`), String(this.chrome.process().pid));
  }

  async page(tokens, who) {
    const context = await this.chrome.createBrowserContext();
    const page = await context.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluateOnNewDocument(hassTokens => {
      localStorage.setItem('hassTokens', hassTokens);
      localStorage.setItem('selectedLanguage', '"en"');
    }, JSON.stringify(tokens));
    await page.evaluateOnNewDocument(() => {
      // Home Assistant nests everything in shadow roots.
      window.__all = (selector, root = document) => {
        const found = [];
        const walk = node => {
          for (const el of node.querySelectorAll('*')) {
            if (el.matches(selector)) found.push(el);
            if (el.shadowRoot) walk(el.shadowRoot);
          }
        };
        walk(root);
        return found;
      };
      window.__card = () => window.__all('vacation-light-card').find(c => c.getClientRects().length)?.shadowRoot;
    });
    const report = (text, kind) => {
      appendFileSync(join(this.dir, 'browser.log'), `${new Date().toISOString()} ${who}: ${text}\n`);
      const lostConnection = kind === 'request' || (kind === 'console' && /websocket|net::ERR_|Failed to (load resource|fetch)|connection (lost|closed|refused)/i.test(text));
      if (!(this.restarting && lostConnection)) this.problems.push(`${who}: ${text}`);
    };
    page.on('console', m => { if (m.type() === 'error' || (m.type() === 'warn' && /vacation/i.test(m.text()))) report(`console ${m.type()}: ${m.text()} ${m.location()?.url ?? ''}`, 'console'); });
    page.on('pageerror', e => report(`page error: ${e.message}\n${e.stack ?? ''}`));
    page.on('requestfailed', r => { const why = r.failure()?.errorText; if (why !== 'net::ERR_ABORTED') report(`request failed: ${r.url()} ${why}`, 'request'); });
    page.on('response', r => { if (r.status() >= 400) report(`HTTP ${r.status()}: ${r.url()}`, 'request'); });
    page.on('request', r => { if (!r.url().startsWith(this.base) && !/^(data|blob):|demo\.home-assistant\.io/.test(r.url())) report(`request leaves the instance: ${r.url()}`); });
    return page;
  }

  // Errors of the log and of the browser since the last step.
  collect() {
    const log = existsSync(this.log) ? readFileSync(this.log, 'utf8') : '';
    const fresh = log.slice(this.logRead);
    this.logRead = log.length;
    const restarted = this.restarted;
    const { found, brands } = complaints(fresh, restarted);
    if (brands.length) notes.push(`${this.home.id}: brand pictures cannot be fetched (log)`);
    for (const line of found) this.check(false, `HA log: ${line.slice(0, 300)}`);
    this.restarted = false;
    for (const problem of this.problems.splice(0)) {
      // The card picker of Home Assistant previews other cards with pictures from its demo server.
      if (/demo\.home-assistant\.io/.test(problem)) continue;
      if (/\/api\/brands\/|brands\.home-assistant\.io/.test(problem)) notes.push(`${this.home.id}: brand pictures cannot be fetched (browser)`);
      else this.check(false, problem.slice(0, 400));
    }
  }
}

/* ---------- Home Assistant's websocket ---------- */
class Socket {
  static open(base, token) {
    return new Promise((done, fail) => {
      const socket = new Socket();
      const ws = socket.ws = new WebSocket(`${base.replace('http', 'ws')}/api/websocket`);
      ws.onerror = () => fail(new Error('websocket failed'));
      ws.onmessage = ({ data }) => {
        for (const msg of [JSON.parse(data)].flat()) {
          if (msg.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: token }));
          else if (msg.type === 'auth_ok') done(socket);
          else if (msg.type === 'auth_invalid') fail(new Error(msg.message));
          else socket.waiting.get(msg.id)?.(msg);
        }
      };
    });
  }
  id = 0;
  waiting = new Map();
  ask(message, want) {
    const id = ++this.id;
    return new Promise((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`no answer to ${message.type}`)), 20000);
      this.waiting.set(id, msg => {
        if (msg.type === 'result' && !msg.success) { clearTimeout(timer); this.waiting.delete(id); fail(Object.assign(new Error(`${message.type}: ${msg.error.code} ${msg.error.message}`), { code: msg.error.code })); }
        else if (msg.type === want) { clearTimeout(timer); this.waiting.delete(id); done(want === 'event' ? msg.event : msg.result); }
      });
      this.ws.send(JSON.stringify({ id, ...message }));
    });
  }
  call(message) { return this.ask(message, 'result'); }
  first(message) { return this.ask(message, 'event'); }
  close() { this.ws.close(); }
}

/* ---------- what a person does ---------- */
// The smallest visible thing to click that carries this text, anywhere in the page.
async function find(page, text, ms = 15000, selector = 'button, ha-button, ha-fab, ha-list-item, ha-md-list-item, ha-list-item-button, ha-combo-box-item, ha-dropdown-item, ha-md-menu-item, ha-card-picker div.card') {
  return until(`something to click called "${text}"`, async () => {
    const handle = await page.evaluateHandle((text, selector) => {
      const textOf = el => {
        let out = '';
        const walk = n => {
          if (n.nodeType === 3) out += n.textContent;
          else if (n.tagName !== 'STYLE') { if (n.shadowRoot) walk(n.shadowRoot); n.childNodes.forEach(walk); }
        };
        walk(el);
        return out.replace(/\s+/g, ' ').trim();
      };
      return window.__all(selector).filter(el => el.getBoundingClientRect().width && textOf(el).includes(text))
        .sort((a, b) => textOf(a).length - textOf(b).length)[0] ?? null;
    }, text, selector);
    return handle.asElement();
  }, ms);
}
// Dialogs grow into place; a click at a button that is still moving can miss it.
const click = async (page, text, ms, selector) => {
  const handle = await find(page, text, ms, selector);
  let last;
  await until(`"${text}" holds still`, async () => {
    const now = JSON.stringify(await handle.boundingBox()), still = now === last;
    last = now;
    return still;
  });
  await handle.click();
};

// A thing inside the card, found by a function of the card's shadow root.
async function inCard(page, what, fn, ...args) {
  return until(`in the card: ${what}`, async () => (await page.evaluateHandle(`(${fn})(window.__card(), ...${JSON.stringify(args)})`)).asElement(), 15000);
}
const press = async (page, selector) => (await inCard(page, selector, (card, s) => card?.querySelector(s), selector)).click();
const read = (page, fn, ...args) => page.evaluate(`(${fn})(window.__card(), ...${JSON.stringify(args)})`);
const row = (page, name, part) => inCard(page, `${part} of ${name}`, (card, name, part) =>
  [...(card?.querySelectorAll('.area') ?? [])].find(r => r.ariaLabel === name)?.querySelectorAll(part.split('#')[0])[+(part.split('#')[1] ?? 0)], name, part);
const PARTS = { on: '.name input', use: 'select#0', sensor: 'select#1', window: 'input[type=checkbox]#1' };

const shot = async (inst, page, name) => {
  const path = join(inst.shots, `${name}.png`);
  await page.bringToFront();
  const card = await page.evaluateHandle(() => window.__card()?.querySelector('ha-card') ?? null);
  if (card.asElement()) await card.asElement().screenshot({ path });
  else await page.screenshot({ path });
  return path;
};

// The start screen of the frontend lies over everything until the app has connected.
async function visit(inst, page, path) {
  await page.bringToFront();
  const go = () => page.goto(inst.base + path, { waitUntil: 'load' });
  await go().catch(err => { if (!err.message.includes('ERR_ABORTED')) throw err; return go(); });
  await until('the frontend is there', () => page.evaluate(() => !document.getElementById('ha-launch-screen')), 30000);
}

async function openDashboard(inst, page, expect = 'ha-card') {
  await visit(inst, page, '/vl-test/0');
  await inCard(page, expect, (card, s) => card?.querySelector(s), expect);
}

const roomsOnScreen = page => read(page, card => ({
  rooms: Object.fromEntries([...card.querySelectorAll('#plan [data-room]')].map(g => [g.dataset.room, g.getAttribute('transform')])),
  lamps: [...card.querySelectorAll('#plan [data-lamp]')].map(g => { const body = g.querySelectorAll('rect')[1]; return `${g.dataset.lamp}:${body.getAttribute('x')},${body.getAttribute('y')}`; }).sort(),
}));
const places = setup => ({ rooms: Object.fromEntries(setup.home.rooms.map(r => [r.id, [r.x, r.y]])), lamps: Object.fromEntries(setup.home.lamps.map(l => [l.entity_id, [l.x, l.y]])) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// What is cut off or lies on top of something else in the card.
const layout = page => read(page, card => {
  const found = [], frame = card.querySelector('ha-card').getBoundingClientRect();
  const visible = el => el.getClientRects().length && el.getBoundingClientRect().width > 0;
  const name = el => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''} "${(el.textContent || el.value || '').trim().slice(0, 40)}"`;
  const hits = (a, b, slack = 1) => a.left < b.right - slack && b.left < a.right - slack && a.top < b.bottom - slack && b.top < a.bottom - slack;
  if (document.documentElement.scrollWidth > window.innerWidth) found.push('the page scrolls sideways');
  // A check over nothing proves nothing.
  const some = (selector, what) => { const all = [...card.querySelectorAll(selector)]; if (!all.length) found.push(`no ${what} to check`); return all; };
  for (const el of some('ha-card *', 'elements')) {
    if (el.closest('svg') || !visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > frame.right + 1 || r.left < frame.left - 1) found.push(`sticks out of the card: ${name(el)}`);
    const style = getComputedStyle(el);
    if (el.matches('button, .row-room, .row-lamp small, label, h2, p, .clock, .status') && style.textOverflow !== 'ellipsis'
      && (el.scrollWidth > el.clientWidth + 1 && el.clientWidth || el.matches('.row-room') && el.scrollHeight > el.clientHeight + 1)) found.push(`cut off or running over: ${name(el)}`);
  }
  const boxes = [...card.querySelectorAll('button, select, input, output, .row-lamp small, .caption, .total, h2')].filter(visible);
  if (!boxes.length) found.push('no controls or captions to check');
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => {
    if (!a.contains(b) && !b.contains(a) && hits(a.getBoundingClientRect(), b.getBoundingClientRect())) found.push(`overlap: ${name(a)} and ${name(b)}`);
  }));
  // The timeline rows have a fixed height and align their text to the bottom, so a room name that wraps
  // runs out at the top, onto the lamp above, and scrollHeight does not count that.
  const rowRooms = [...card.querySelectorAll('.row-room')].filter(el => visible(el) && el.textContent.trim());
  if (card.querySelector('#names') && visible(card.querySelector('#names')) && !rowRooms.length) found.push('no room name in the timeline to check');
  for (const el of rowRooms) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const text = range.getBoundingClientRect(), row = el.getBoundingClientRect();
    if (text.top < row.top - 2 || text.bottom > row.bottom + 2) found.push(`room name runs out of its timeline row: "${el.textContent}"`);
  }
  const seen = el => {
    const box = el.getBoundingClientRect();
    if (!el.matches('.room-name') || !el.getAttribute('clip-path')) return box;
    const wall = el.closest('[data-room]').querySelector('.wall').getBoundingClientRect();
    return { left: Math.max(box.left, wall.left), right: Math.min(box.right, wall.right), top: Math.max(box.top, wall.top), bottom: Math.min(box.bottom, wall.bottom) };
  };
  const titles = [...card.querySelectorAll('#plan .room-name')].filter(visible);
  if (card.querySelector('#plan') && visible(card.querySelector('#plan')) && !titles.length) found.push('no room name in the plan to check');
  for (const title of titles) {
    const wall = title.closest('[data-room]').querySelector('.wall').getBoundingClientRect();
    if (seen(title).right > wall.right + 1) found.push(`room name wider than its room in the plan: "${title.textContent}"`);
  }
  const labels = [...card.querySelectorAll('#plan text.lamp-name, #plan text.room-name, #plan text.street')].filter(visible);
  labels.forEach((a, i) => labels.slice(i + 1).forEach(b => {
    if (hits(seen(a), seen(b), 2)) found.push(`names on top of each other in the plan: "${a.textContent}" and "${b.textContent}"`);
  }));
  return [...new Set(found)];
});

async function look(inst, page, name, expected) {
  await shot(inst, page, name);
  for (const finding of (await layout(page)).filter(f => !expected?.test(f)).slice(0, 12)) inst.check(false, `layout ${name}: ${finding}`);
}

async function setDates(page, first, last) {
  await read(page, (card, first, last) => {
    for (const [id, value] of [['first', first], ['last', last]]) {
      const input = card.getElementById(id);
      input.value = value;
      input.dispatchEvent(new Event('change'));
    }
  }, first, last);
}
const day = (zone, offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(Date.now() + offset * 86400e3);
const hour = zone => Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(Date.now()));

// The evening must be running. Its start can be no earlier than 15:00, so outside of the evening the instance
// moves to a time zone where it is about 19:00.
async function eveningZone(inst) {
  if (hour(ZONE) >= 16 && hour(ZONE) < 21) return ZONE;
  const offset = ((19 - new Date().getUTCHours() + 36) % 24) - 12;
  const zone = offset ? `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}` : 'UTC';
  await inst.ws.call({ type: 'config/core/update', time_zone: zone });
  notes.push(`${inst.home.id}: time zone ${zone} for a vacation, so that the evening runs now`);
  return zone;
}
// The settings that keep lamps on from the start and commands coming, whoever is in which room. Then "Begin".
async function beginWave(page, zone) {
  await press(page, '#play');
  await click(page, 'Wave only', 5000, 'button');
  await slide(page, 'wave-period', 'Home'); // the shortest wave: a command every few seconds
  await slide(page, 'start', 'Home');
  // Fewer commands, or the plan of a large home is too large to send.
  await slide(page, 'min_gap', ...Array(10).fill('ArrowRight'));
  await setDates(page, day(zone), day(zone, 1));
}

// A slider of the card, moved with the keys as a person could.
async function slide(page, key, ...keys) {
  const slider = await inCard(page, `slider ${key}`, (card, key) => card?.getElementById(`f-${key}`), key);
  await slider.focus();
  for (const k of keys) await page.keyboard.press(k);
}

async function addIntegration(inst, page) {
  await visit(inst, page, `/config/integrations/dashboard`);
  await click(page, 'Add integration');
  await sleep(800);
  await page.keyboard.type('Vacation Light', { delay: 20 });
  await sleep(500);
  await click(page, 'Vacation Light', 15000, 'ha-list-item, ha-md-list-item, ha-list-item-button, ha-combo-box-item, ha-integration-list-item');
}

/* ---------- the floor plan editor ---------- */
const storedHome = inst => inst.stored('setup').home;
const byName = (home, name) => home.rooms.find(r => r.name === name);
const openings = r => r.openings ?? [];
const entranceRoom = home => home.rooms.find(r => openings(r).some(o => o.kind === 'entrance'));
// The rule of the spec, written down a second time on purpose.
const expectedHub = (home, before) => { const halls = home.rooms.filter(r => r.use === 'hall'), among = halls.length ? halls : home.rooms; return (among.find(r => r.door) ?? among.find(r => r.id === before) ?? among[0]).id; };

// What must hold after every edit. before: the hub as it was, if the edit could move it.
function invariants(inst, when, before) {
  const home = storedHome(inst);
  const entrances = home.rooms.flatMap(openings).filter(o => o.kind === 'entrance').length;
  inst.check(entrances === 1, `${when}: ${entrances} entrances`);
  const hub = expectedHub(home, before ?? home.hub);
  inst.check(home.hub === hub, `${when}: hub is ${home.hub}, expected ${hub}`);
  for (const r of home.rooms) {
    inst.check(!!r.window === openings(r).some(o => o.kind === 'street'), `${when}: "${r.name}" window=${!!r.window} does not follow its street windows`);
    inst.check(!!r.door === openings(r).some(o => o.kind === 'entrance'), `${when}: "${r.name}" door=${!!r.door} does not follow the entrance`);
    inst.check(r.w >= 20 && r.w <= 120 && r.h >= 16 && r.h <= 90 && Number.isInteger(r.w) && Number.isInteger(r.h), `${when}: "${r.name}" is ${r.w}x${r.h}`);
    for (const o of openings(r)) {
      const length = o.wall === 'left' || o.wall === 'right' ? r.h : r.w, half = (o.kind === 'door' || o.kind === 'entrance' ? 7 : 0.44 * length) / 2 / length;
      inst.check(o.at >= half - 1e-6 && o.at <= 1 - half + 1e-6, `${when}: ${o.kind} of "${r.name}" sticks out over a corner (at ${o.at})`);
    }
    for (const l of home.lamps.filter(l => l.room === r.id)) inst.check(l.x >= 1 && l.x <= r.w - 1 && l.y >= 1 && l.y <= r.h - 1, `${when}: a lamp of "${r.name}" is outside (${l.x},${l.y} in ${r.w}x${r.h})`);
  }
}

// Saving waits a moment after the last change, so ask until it is there.
async function stored(inst, what, probe) {
  await until(what, () => probe(storedHome(inst)), 6000).catch(() => inst.check(false, `not stored: ${what}`));
  return storedHome(inst);
}

// The evening as it is shown: its totals and the picture of every command. Only while paused.
const evening = page => read(page, card => card.querySelector('#total').textContent + card.querySelector('#canvas').toDataURL());
// What the plan shows, without what moves by itself.
const shape = page => read(page, card => [...card.querySelectorAll('#plan [data-room]')].map(g => [g.dataset.room, g.getAttribute('transform'),
  g.querySelector('.wall').getAttribute('width'), g.querySelector('.wall').getAttribute('height'),
  ...[...g.querySelectorAll('[data-opening]')].map(o => `${o.getAttribute('transform')} ${o.querySelector('rect').getAttribute('height')}`),
  ...[...g.querySelectorAll('[data-lamp]')].map(l => { const b = l.querySelectorAll('rect')[1]; return `${l.dataset.lamp}:${b.getAttribute('x')},${b.getAttribute('y')}`; })].join('|')).sort());

// The card plays by itself. Stop it at the same minute of the evening every time.
async function still(page) {
  const playing = await read(page, card => card.querySelector('#play').textContent === 'Pause');
  if (playing) await press(page, '#play');
  const track = await inCard(page, 'timeline', card => card?.querySelector('#track'));
  await track.focus();
  for (const key of ['Home', 'PageDown', 'PageDown', 'PageDown']) await page.keyboard.press(key);
}
async function openEditor(inst, page) {
  await openDashboard(inst, page, '#arrange');
  await still(page);
  await press(page, '#arrange');
  await inCard(page, 'tools', card => card?.querySelector('#tools:not([hidden])'));
}
const showPlan = page => read(page, card => card.querySelector('#plan').scrollIntoView({ block: 'center' }));

// A point of the screen where a finger or the mouse really gets this thing, searched over its box.
// what: a selector inside #plan; plain: the room itself, not something that lies in it.
const hitPoint = (page, what, plain = false) => read(page, (card, what, plain) => {
  const el = card.querySelector(`#plan ${what}`);
  if (!el) return null;
  el.scrollIntoView({ block: 'center' });
  const box = (el.querySelector('.hit, :scope > rect.wall, :scope > rect') ?? el).getBoundingClientRect();
  const steps = [0.5, 0.3, 0.7, 0.15, 0.85, 0.05, 0.95];
  for (const fy of steps) for (const fx of steps) {
    const x = box.left + box.width * fx, y = box.top + box.height * fy, top = card.elementFromPoint(x, y);
    if (!top || !el.contains(top)) continue;
    if (plain && top.closest('[data-lamp], [data-opening], [data-size]')) continue;
    return { x, y };
  }
  return null;
}, what, plain);
const coveredBy = (page, what) => read(page, (card, what) => {
  const box = card.querySelector(`#plan ${what}`).getBoundingClientRect(), top = card.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  const owner = top?.closest('[data-size], [data-lamp], [data-opening], [data-room]');
  return owner ? [...owner.attributes].filter(a => a.name.startsWith('data-')).map(a => `${a.name}=${a.value}`).join() : top?.tagName;
}, what);
const inRoom = id => `[data-room="${id}"]`;
const opening = (id, i) => `[data-room="${id}"] [data-opening="${i}"]`;

async function selectRoom(page, id) {
  await showPlan(page);
  const at = await hitPoint(page, inRoom(id), true);
  if (!at) throw new Error(`room ${id} cannot be tapped: ${await coveredBy(page, inRoom(id))}`);
  await page.mouse.click(at.x, at.y);
  await inCard(page, `selected room ${id}`, (card, id) => card?.querySelector(`#plan [data-room="${id}"].selected`), id);
}
const tool = (page, name) => press(page, `[data-tool="${name}"]`);
const focusOn = (page, what) => read(page, (card, what) => card.querySelector(`#plan ${what}`).focus(), what);
async function keys(page, key, times = 1, shift = false) {
  if (shift) await page.keyboard.down('Shift');
  for (let i = 0; i < times; i++) await page.keyboard.press(key);
  if (shift) await page.keyboard.up('Shift');
}
// Press the mouse on a point and move it through offsets from there.
async function pull(page, from, ...path) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (const [dx, dy] of path) await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 });
  await page.mouse.up();
}
// Screen pixels per unit of the plan.
const scale = (page, id) => read(page, (card, id) => { const w = card.querySelector(`#plan [data-room="${id}"] .wall`); return w.getBoundingClientRect().width / +w.getAttribute('width'); }, id);
async function grabSize(page) {
  const at = await hitPoint(page, '[data-size]');
  if (!at) throw new Error(`the size handle cannot be grabbed, it lies under ${await coveredBy(page, '[data-size]')}`);
  return at;
}
// Drag an opening to a place on a wall of its room.
async function dragTo(inst, page, id, i, wall, along) {
  await showPlan(page);
  const from = await hitPoint(page, opening(id, i));
  if (!inst.check(from, `opening ${i} of ${id} cannot be grabbed, it lies under ${await coveredBy(page, opening(id, i))}`)) return;
  const to = await read(page, (card, id, i, wall, along) => {
    const room = card.querySelector(`#plan [data-room="${id}"] .wall`).getBoundingClientRect();
    const own = card.querySelector(`#plan [data-room="${id}"] [data-opening="${i}"] .hit`).getBoundingClientRect();
    const x = wall === 'left' ? room.left : wall === 'right' ? room.right : room.left + room.width * along;
    const y = wall === 'top' ? room.top : wall === 'bottom' ? room.bottom : room.top + room.height * along;
    return [x - (own.left + own.width / 2), y - (own.top + own.height / 2)];
  }, id, i, wall, along);
  await pull(page, from, to);
}
// A point on the drawn door or window itself, a quarter into it from inside the room, and what gets it there.
const onBar = (page, id, i, wall) => read(page, (card, id, i, wall) => {
  const bar = card.querySelector(`#plan [data-room="${id}"] [data-opening="${i}"] rect`);
  bar.scrollIntoView({ block: 'center' });
  const r = bar.getBoundingClientRect(), x = r.left + r.width * (wall === 'right' ? 0.25 : 0.5), y = r.top + r.height * (wall === 'bottom' ? 0.25 : 0.5);
  const top = card.elementFromPoint(x, y);
  return { x, y, gets: top?.closest('[data-size]') ? 'the size handle' : top?.closest('[data-opening]')?.dataset.opening === String(i) ? 'itself' : top?.closest('[data-lamp]') ? 'a lamp' : 'something else' };
}, id, i, wall);
const openingIndex = (home, id, kind) => openings(home.rooms.find(r => r.id === id)).findIndex(o => o.kind === kind);

// Every editor step starts from the flat as the form made it, so that one defect does not spill into the next step.
async function reset(inst) {
  await inst.ws.call({ type: `${DOMAIN}/stop` });
  await inst.ws.call({ type: 'config/core/update', time_zone: ZONE });
  const { revision } = inst.stored('setup'), next = `reset-${Date.now()}`;
  if (revision === inst.pristine.revision) return;
  await inst.ws.call({ type: `${DOMAIN}/save`, setup: { home: inst.pristine.home, params: inst.pristine.params }, revision: next, before: [revision] });
  await until('the flat is back as the form made it', () => inst.stored('setup').revision === next);
}

/* ---------- the steps: one entry each ---------- */
// needs: 'setup' means that the home must have got through the form.
const STEPS = [
  {
    id: 'a', title: 'add once, refuse twice, card on a dashboard',
    async run(inst, page) {
      inst.check(!(await inst.ws.call({ type: 'get_config' })).components.includes(DOMAIN), 'the integration is loaded before anybody added it');
      await addIntegration(inst, page);
      await shot(inst, page, 'a-flow');
      await click(page, 'Submit');
      await until('one config entry', async () => (await inst.entries()).length === 1);
      await until('the entry is loaded', async () => (await inst.entries())[0].state === 'loaded');
      await sleep(1000);
      await shot(inst, page, 'a-added');

      await addIntegration(inst, page);
      await sleep(1500);
      await shot(inst, page, 'a-second-time');
      const said = await page.evaluate(() => window.__all('ha-dialog, ha-adaptive-dialog, ha-wa-dialog, dialog-data-entry-flow, dialog-box').map(d => d.shadowRoot ? window.__all('*', d.shadowRoot).map(e => [...e.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('')).join(' ') : d.textContent).join(' '));
      inst.check(/only one|single|already (configured|set up)|one configuration/i.test(said), 'adding it a second time: no dialog says that only one is possible');
      const flow = await inst.post('/api/config/config_entries/flow', { handler: DOMAIN }, inst.token);
      inst.check(flow.type === 'abort' && flow.reason === 'single_instance_allowed', `a second flow is not refused: ${JSON.stringify(flow).slice(0, 200)}`);
      inst.check((await inst.entries()).length === 1, 'there is more than one config entry');

      await visit(inst, page, `/vl-test/0?edit=1`);
      await click(page, 'Add card');
      await sleep(1000);
      await click(page, 'By card', 10000, 'ha-tab-group-tab, wa-tab, [role=tab]');
      await sleep(1000);
      await (await find(page, '', 10000, 'ha-input-search, search-input, search-input-outlined, ha-input, input')).click();
      await page.keyboard.type('Vacation', { delay: 20 });
      await sleep(1000);
      await shot(inst, page, 'a-card-picker');
      // The name in the picker is chosen when the card's file loads, before the frontend knows the user's language.
      const offered = await page.evaluate(() => ({ name: window.customCards?.find(c => c.type === 'vacation-light-card')?.name, browser: navigator.language }));
      inst.check(offered.name, 'the card does not offer itself to the card picker');
      notes.push(`card picker: HA user language "en", browser language "${offered.browser}", card name "${offered.name}"`);
      await click(page, offered.name ?? 'Vacation Light', 15000, 'div.card, ha-card-picker div, ha-md-list-item, ha-list-item-button, ha-combo-box-item');
      await click(page, 'Save');
      await until('the card is in the dashboard', async () => JSON.stringify(await inst.ws.call({ type: 'lovelace/config', url_path: 'vl-test' })).includes('custom:vacation-light-card'));
    },
  },
  {
    id: 'b', title: 'form, guesses, apply, plan and timeline',
    async run(inst, page) {
      await openDashboard(inst, page, '.setup');
      await shot(inst, page, 'b-form');
      const listed = await read(page, card => [...card.querySelectorAll('.area')].map(r => ({
        name: r.ariaLabel, on: r.querySelector('.name input').checked, use: r.querySelector('select').value, text: r.querySelector('small').textContent,
      })));
      const form = async () => read(page, card => ({
        disabled: card.querySelector('.setup .strong').disabled, note: card.querySelector('.setup .actions').previousElementSibling.textContent,
      }));
      if (!inst.home.rooms.some(r => r.lamps.length)) {
        const { disabled, note } = await form();
        inst.check(/no area with lamps/i.test(note), `no lamp in any area, but the card says: "${note}"`);
        inst.check(disabled, 'no lamp in any area, but "Apply" can be pressed');
        return;
      }
      for (const r of inst.home.rooms) {
        const shown = listed.find(l => l.name === r.name);
        if (!r.lamps.length && !r.motion && r.use !== 'hall') continue;
        if (!inst.check(shown, `area "${r.name}" is not in the form`)) continue;
        inst.check(shown.use === r.use, `"${r.name}": guessed use "${shown.use}", expected "${r.use}"`);
        inst.check(shown.on === (r.lamps.length > 0 || r.use === 'hall'), `"${r.name}": starts ${shown.on ? 'ticked' : 'not ticked'}`);
      }
      const grouped = inst.home.rooms.find(r => r.group);
      if (grouped) inst.check(/Gruppe \(group\)/.test(listed.find(l => l.name === grouped.name)?.text), 'the lamp group is not marked as a group');
      for (const r of inst.home.rooms) {
        if (r.unavailable) inst.check(/\(offline\)/.test(listed.find(l => l.name === r.name)?.text), `"${r.name}": the unavailable lamp is not marked`);
      }
      inst.check(listed.length && !listed.some(l => / \(maybe cloud\)/.test(l.text)), 'a local lamp is marked as maybe cloud');
      if (inst.devices.some(d => !d.room)) {
        const loose = inst.devices.find(d => !d.room && d.kind !== 'motion');
        inst.check(!listed.some(l => l.text.includes(loose.name)), 'a lamp without an area is listed');
      }
      // A second room to choose: tick what the form offers until "Apply" works.
      for (const r of inst.home.rooms.filter(r => !r.lamps.length && r.use !== 'hall' && listed.some(l => l.name === r.name))) {
        if ((await form()).disabled) await (await row(page, r.name, PARTS.on)).click();
      }
      for (const r of inst.home.rooms) if (r.window) await (await row(page, r.name, PARTS.window)).click();
      const { disabled, note } = await form();
      if (!inst.check(!disabled, `"Apply" cannot be pressed although there is a lamp and ${inst.home.rooms.length} areas; the form lists ${listed.length} and says "${note}"`)) return;
      await shot(inst, page, 'b-form-filled');
      const ticked = await read(page, card => [...card.querySelectorAll('.area')].filter(r => r.querySelector('.name input').checked).map(r => r.ariaLabel));
      await press(page, '.setup .strong');
      await inCard(page, 'plan and timeline', card => card?.querySelector('#plan [data-room]'));
      await inCard(page, 'timeline', card => card?.querySelector('#names .row-lamp'));
      await until('the setup is stored', () => inst.stored('setup'));
      const { home } = inst.stored('setup');
      const rooms = home.rooms.map(r => r.name).sort();
      inst.check(same(rooms, [...ticked].sort()), `ticked were ${ticked}, stored are ${rooms}`);
      const must = inst.devices.filter(d => d.kind !== 'motion' && ticked.includes(d.room)).map(d => `light.${d.id} in ${d.room}${d.unavailable ? ', unticked' : ''}`);
      if (grouped && ticked.includes(grouped.name)) must.push(`light.gruppe in ${grouped.name}, unticked`);
      const got = home.lamps.map(l => `${l.entity_id} in ${home.rooms.find(r => r.id === l.room)?.name}${l.muted ? ', unticked' : ''}`);
      const missing = must.filter(m => !got.includes(m)), extra = got.filter(g => !must.includes(g));
      inst.check(!missing.length && !extra.length && got.length === must.length, `stored lamps are not those of the ticked rooms: missing [${missing.join('; ')}], unexpected [${extra.join('; ')}]`);
      const told = await inst.subscribed();
      inst.check(same(told.setup?.home.rooms, home.rooms), 'Home Assistant tells another window other rooms than it stored');
      for (const r of inst.home.rooms) {
        const kept = home.rooms.find(k => k.name === r.name);
        if (!r.lamps.length && !r.motion && r.use !== 'hall') continue;
        if (inst.check(kept, `"${r.name}" is not in the stored flat`)) inst.check(!!kept.window === !!r.window, `"${r.name}": window stored as ${!!kept.window}, chosen ${!!r.window}`);
      }
      home.rooms.forEach((a, i) => home.rooms.slice(i + 1).forEach(b => inst.check(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `"${a.name}" and "${b.name}" overlap in the plan`)));
      const drawn = await read(page, card => ({ rooms: card.querySelectorAll('#plan [data-room]').length, lamps: card.querySelectorAll('#plan [data-lamp]').length, names: [...card.querySelectorAll('#plan .room-name')].map(t => t.textContent), bold: card.querySelectorAll('.app b').length }));
      inst.check(drawn.rooms === home.rooms.length && drawn.lamps === home.lamps.length, `plan draws ${drawn.rooms} rooms and ${drawn.lamps} lamps, stored ${home.rooms.length} and ${home.lamps.length}`);
      inst.check(home.rooms.every(r => drawn.names.includes(r.name)) && !drawn.bold, 'an area name is not shown as it was typed');
      await press(page, '#play'); // it plays by itself; stop for the pictures
      await look(inst, page, 'b-plan');
    },
  },
  {
    id: 'c', title: 'arrange, reload, restart', needs: 'setup',
    async run(inst, page) {
      await openDashboard(inst, page, '#arrange');
      const before = places(inst.stored('setup'));
      await press(page, '#arrange');
      const { home } = inst.stored('setup');
      const target = home.rooms.reduce((a, b) => b.x + b.y > a.x + a.y ? b : a), keyed = home.rooms.find(r => r !== target);
      const lampRoom = home.rooms.find(r => r !== target && home.lamps.some(l => l.room === r.id)) ?? target;
      // Drag a room by its free lower left corner, past the edge of the plan.
      const corner = async id => (await inCard(page, `room ${id}`, (card, id) => card?.querySelector(`#plan [data-room="${id}"] .wall`), id));
      const drag = async (handle, at, dx, dy) => {
        await handle.scrollIntoView();
        const box = await handle.boundingBox(), from = [box.x + box.width * at[0], box.y + box.height * at[1]];
        await page.mouse.move(...from);
        await page.mouse.down();
        await page.mouse.move(from[0] + dx, from[1] + dy, { steps: 8 });
        await page.mouse.up();
        return box;
      };
      const box = await (await corner(target.id)).boundingBox();
      await drag(await corner(target.id), [0.08, 0.6], box.width * 0.3, box.height * 0.3);
      // Arrow keys: two presses without touching the focus in between.
      await read(page, (card, id) => card.querySelector(`#plan [data-room="${id}"]`).focus(), keyed.id);
      const moves = keyed.y >= 2 ? 'ArrowUp' : 'ArrowDown';
      await page.keyboard.press(moves);
      await page.keyboard.press(moves);
      const lamp = home.lamps.findIndex(l => l.room === lampRoom.id);
      const dot = await inCard(page, `lamp ${lamp}`, (card, i) => card?.querySelector(`#plan [data-lamp="${i}"] rect`), lamp);
      await drag(dot, [0.5, 0.5], 25, 25);
      await shot(inst, page, 'c-arranging');
      await press(page, '#arrange');
      await until('the move is stored', () => !same(places(inst.stored('setup')), before));
      await sleep(1500);
      const after = places(inst.stored('setup'));
      const rel = (p, a, b) => [p.rooms[a][0] - p.rooms[b][0], p.rooms[a][1] - p.rooms[b][1]];
      const anchor = home.rooms.find(r => r !== target && r !== keyed)?.id;
      if (anchor) {
        inst.check(!same(rel(before, target.id, anchor), rel(after, target.id, anchor)), 'the dragged room did not move');
        const d = rel(after, keyed.id, anchor)[1] - rel(before, keyed.id, anchor)[1];
        inst.check(d === (moves === 'ArrowUp' ? -2 : 2), `two presses of ${moves} moved the room by ${d}`);
      } else inst.check(!same(rel(before, target.id, keyed.id), rel(after, target.id, keyed.id)), 'neither drag nor arrow keys changed how the rooms lie');
      const moved = home.lamps[lamp].entity_id;
      inst.check(!same(before.lamps[moved], after.lamps[moved]), 'the dragged lamp did not move');
      const screen = await roomsOnScreen(page);
      await look(inst, page, 'c-arranged');
      await openDashboard(inst, page, '#plan [data-room]');
      inst.check(same(await roomsOnScreen(page), screen), 'after a reload the plan looks different');
      inst.check(same(places(inst.stored('setup')), after), 'a reload changed the stored places');
      await inst.restart();
      await openDashboard(inst, page, '#plan [data-room]');
      inst.check(same(await roomsOnScreen(page), screen), 'after a restart the plan looks different');
      inst.check(same(places(inst.stored('setup')), after), 'a restart changed the stored places');
    },
  },
  {
    id: 'd', title: 'form again: cancel, then change', needs: 'setup',
    async run(inst, page) {
      await openDashboard(inst, page, '#edit');
      const before = inst.stored('setup');
      const changed = inst.home.rooms.find(r => r.lamps.length && !r.unavailable && r.use !== 'hall') ?? inst.home.rooms[0];
      const tick = async () => (await row(page, changed.name, PARTS.window)).click();
      await press(page, '#edit');
      const kept = await read(page, card => [...card.querySelectorAll('.area')].map(r => [r.ariaLabel, r.querySelector('.name input').checked, r.querySelector('select').value, r.querySelectorAll('input[type=checkbox]')[1].checked]));
      for (const [name, on, use, window] of kept) {
        const was = before.home.rooms.find(r => r.name === name);
        inst.check(on === !!was && (!was || (use === was.use && window === !!was.window)), `the form does not show what was chosen for "${name}"`);
      }
      await tick();
      await click(page, 'Cancel', 5000, 'button');
      await sleep(1500);
      inst.check(same(inst.stored('setup'), before), '"Cancel" changed what is stored');
      await press(page, '#edit');
      await tick();
      await press(page, '.setup .strong');
      await until('the change is stored', () => inst.stored('setup').revision !== before.revision);
      const after = inst.stored('setup');
      const flag = setup => !!setup.home.rooms.find(r => r.name === changed.name).window;
      inst.check(flag(after) !== flag(before), `the window of "${changed.name}" was not changed`);
      inst.check(same(places(after), places(before)), 'applying a changed answer moved rooms or lamps');
      await inCard(page, 'plan', card => card?.querySelector('#plan [data-room]'));
    },
  },
  {
    id: 'e', title: '390 px and dark theme',
    async run(inst, page) {
      const ready = inst.stored('setup') ? '#plan [data-room]' : '.setup';
      for (const [name, width, scheme] of [['narrow-light', 390, 'light'], ['narrow-dark', 390, 'dark'], ['wide-dark', 1280, 'dark']]) {
        await page.setViewport({ width, height: 844 });
        await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
        await openDashboard(inst, page, ready);
        await sleep(700);
        if (ready !== '.setup') await press(page, '#play');
        await look(inst, page, `e-${name}-${ready === '.setup' ? 'form' : 'plan'}`);
        if (ready !== '.setup' && width === 390) {
          await press(page, '#edit');
          await inCard(page, 'form', card => card?.querySelector('.setup'));
          await sleep(300);
          await look(inst, page, `e-${name}-form`);
          await click(page, 'Cancel', 5000, 'button');
          await press(page, '#arrange');
          await look(inst, page, `e-${name}-arranging`);
          await press(page, '#arrange');
        }
      }
      await page.setViewport({ width: 1280, height: 900 });
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    },
  },
  {
    id: 'f', title: 'vacation, restart, second user, end', needs: 'setup',
    async run(inst, page) {
      const zone = await eveningZone(inst);
      await openDashboard(inst, page, '#begin');
      await beginWave(page, zone);
      await look(inst, page, 'f-before-start');
      const sent = inst.commands().length;
      await press(page, '#begin');
      await until('the plan is stored', () => inst.stored('plan'), 10000);
      const plan = inst.stored('plan');
      inst.check(plan.nights.length === 2 && plan.nights[0].date === day(zone), `stored nights: ${plan.nights.map(n => n.date)}, expected tonight and tomorrow`);
      const on = async () => { const states = await inst.states(); return plan.lamps.filter(id => states.get(id)?.state === 'on'); };
      await until('a lamp of the plan goes on', async () => (await on()).length, 20000).catch(() => inst.check(false, 'no lamp of the plan came on although the evening is running'));
      inst.check(inst.commands().slice(sent).some(c => c.service === 'turn_on' && plan.lamps.includes(c.lamp)), 'no lamp got a turn_on command');
      // A later command, sent because its time has come: wait until the first burst is over, then for more.
      await sleep(2000);
      const first = inst.commands().length;
      await until('a later command', () => inst.commands().length > first, 60000).catch(() => inst.check(false, 'no further command within 60 s'));
      await inCard(page, 'the end button', card => card?.querySelector('#vacation-end:not([hidden]) #end'));
      await look(inst, page, 'f-running');

      const running = async () => (await inst.subscribed()).status;
      const was = await running();
      inst.check(was?.nights === 2, `status before the restart: ${JSON.stringify(was)}`);
      inst.check((await inst.states()).get('binary_sensor.vacation_light_vacation')?.state === 'on', 'the binary sensor "Vacation" is not on');
      const mark = await inst.restart();
      inst.check(same(await running(), was), `after the restart the status is ${JSON.stringify(await running())}`);
      await until('commands after the restart', () => inst.commands().length > mark, 45000).catch(() => inst.check(false, 'after the restart no command goes out within 45 s'));

      const guest = await inst.page(inst.guest, 'guest');
      await openDashboard(inst, guest, '.vacation');
      const sees = await read(guest, card => ({
        rooms: card.querySelectorAll('.area, #plan, #names, #edit, .setup').length, text: card.textContent,
        start: !!card.querySelector('#vacation-form:not([hidden])'), end: !!card.querySelector('#vacation-end:not([hidden]) #end'),
      }));
      inst.check(sees.rooms === 0 && !inst.home.rooms.some(r => sees.text.includes(r.name)), 'the user who is not an administrator sees rooms');
      inst.check(!sees.start, 'the user who is not an administrator is offered to start');
      inst.check(sees.end && /vacation (runs|is running)/i.test(sees.text), 'the user who is not an administrator sees no status or no button to end');
      const socket = await Socket.open(inst.base, inst.guest.access_token);
      inst.check((await socket.first({ type: `${DOMAIN}/subscribe` })).setup === null, 'the websocket tells the guest rooms and settings');
      for (const [type, extra] of [['start', { plan }], ['save', { setup: {}, revision: 'x', before: [] }]]) {
        const code = await socket.call({ type: `${DOMAIN}/${type}`, ...extra }).then(() => 'accepted', e => e.code);
        inst.check(code === 'unauthorized', `the guest may call ${type}: ${code}`);
      }
      socket.close();
      await look(inst, guest, 'f-guest');
      await press(guest, '#end');
      await until('the plan file is gone', () => !inst.stored('plan'), 10000).catch(() => inst.check(false, 'the plan file is still there after "End vacation"'));
      await until('the lamps are off', async () => !(await on()).length, 15000).catch(async () => inst.check(false, `still on after the end: ${await on()}`));
      await sleep(1000);
      inst.check(!(await on()).length && !inst.stored('plan'), 'a lamp or the plan came back after the end');
      inst.check((await running()) === null, 'the status still says that a vacation runs');
      await until('the guest sees that it is over', () => read(guest, card => /No vacation is running/.test(card.textContent)), 5000).catch(() => inst.check(false, 'the guest card does not say that the vacation is over'));
      await guest.browserContext().close();
      if (zone !== ZONE) await inst.ws.call({ type: 'config/core/update', time_zone: ZONE });
    },
  },
  {
    id: 'h', reset: true, title: 'editor: resize a room', needs: 'setup',
    async run(inst, page) {
      await openEditor(inst, page);
      const start = storedHome(inst);
      // The first room that is drawn: the others come later and lie over it once it has grown.
      const room = start.rooms.find(r => start.lamps.some(l => l.room === r.id));
      const mine = home => home.rooms.find(r => r.id === room.id), size = home => `${mine(home).w}x${mine(home).h}`;
      const places = home => JSON.stringify([home.rooms.map(r => [r.id, r.x, r.y, r.w, r.h]), home.lamps.map(l => [l.x, l.y])]);
      const before = await evening(page);
      await selectRoom(page, room.id);
      let unit = await scale(page, room.id);
      await pull(page, await grabSize(page), [8 * unit, 6 * unit]);
      let home = await stored(inst, 'the larger size', h => mine(h).w > room.w);
      inst.check(Math.abs(mine(home).w - room.w - 8) <= 1 && Math.abs(mine(home).h - room.h - 6) <= 1, `dragged by 8x6 units: ${room.w}x${room.h} became ${size(home)}`);
      await sleep(300);
      inst.check(await evening(page) === before, 'making a room larger changed the lamp commands');

      // Small and back again within one drag loses nothing.
      const kept = places(home);
      await showPlan(page);
      unit = await scale(page, room.id);
      await pull(page, await grabSize(page), [-400, -400], [0, 0]);
      await sleep(1500);
      inst.check(places(storedHome(inst)) === kept, 'dragging small and large again in one go changed sizes or lamps');

      await showPlan(page);
      await pull(page, await grabSize(page), [-600, -600]);
      home = await stored(inst, 'the smallest size', h => size(h) === '20x16');
      inst.check(size(home) === '20x16', `smallest size by mouse is ${size(home)}, expected 20x16`);
      invariants(inst, 'at the smallest size');
      await showPlan(page);
      await shot(inst, page, 'h-smallest');
      await focusOn(page, inRoom(room.id));
      await keys(page, 'ArrowLeft', 2, true); await keys(page, 'ArrowUp', 2, true);
      await sleep(1500);
      inst.check(size(storedHome(inst)) === '20x16', `Shift+arrows pass the lower limit: ${size(storedHome(inst))}`);
      await keys(page, 'ArrowRight', 3, true); await keys(page, 'ArrowDown', 2, true);
      home = await stored(inst, 'two keys larger', h => size(h) === '23x18');
      inst.check(size(home) === '23x18', `three Shift+Right and two Shift+Down from 20x16 give ${size(home)} (focus lost?)`);

      await showPlan(page);
      await pull(page, await grabSize(page), [900, 700]);
      home = await stored(inst, 'the largest size', h => size(h) === '120x90');
      inst.check(size(home) === '120x90', `largest size by mouse is ${size(home)}, expected 120x90`);
      await focusOn(page, inRoom(room.id));
      await keys(page, 'ArrowRight', 2, true); await keys(page, 'ArrowDown', 2, true);
      await sleep(1500);
      inst.check(size(storedHome(inst)) === '120x90', `Shift+arrows pass the upper limit: ${size(storedHome(inst))}`);
      invariants(inst, 'at the largest size');
      await look(inst, page, 'h-largest', /names on top of each other/);
      await showPlan(page);
      inst.check(await hitPoint(page, '[data-size]'), `once "${room.name}" is large, its size handle lies under ${await coveredBy(page, '[data-size]')}: it cannot be made small again by mouse or finger`);

      await reset(inst);
      await openEditor(inst, page);
      await selectRoom(page, room.id);
      unit = await scale(page, room.id);
      await pull(page, await grabSize(page), [15 * unit, 10 * unit]);
      home = await stored(inst, 'a middle size', h => mine(h).w > room.w);
      await sleep(1500);
      await openDashboard(inst, page, '#plan [data-room]');
      const wall = await read(page, (card, id) => { const w = card.querySelector(`#plan [data-room="${id}"] .wall`); return `${w.getAttribute('width')}x${w.getAttribute('height')}`; }, room.id);
      inst.check(wall === size(storedHome(inst)), `after a reload the room is drawn ${wall}, stored ${size(storedHome(inst))}`);
    },
  },
  {
    id: 'i', reset: true, title: 'editor: windows, doors, entrance on walls', needs: 'setup',
    async run(inst, page) {
      await openEditor(inst, page);
      let home = storedHome(inst);
      const room = home.rooms.find(r => !openings(r).length) ?? home.rooms.find(r => !r.door), id = room.id;
      const mine = h => openings(h.rooms.find(r => r.id === id)), of = (h, kind) => mine(h).find(o => o.kind === kind);
      const before = await evening(page);
      await selectRoom(page, id);
      for (const [name, wall] of [['street', 'left'], ['window', 'top'], ['door', 'right']]) {
        await tool(page, name);
        home = await stored(inst, `the new ${name}`, h => of(h, name));
        const i = openingIndex(home, id, name);
        await dragTo(inst, page, id, i, wall, 0.5);
        home = await stored(inst, `${name} on the ${wall} wall`, h => of(h, name)?.wall === wall);
      }
      invariants(inst, 'after adding');
      const seen = await read(page, (card, id) => ({ street: card.querySelectorAll('#plan .street').length, beams: card.querySelectorAll(`#plan [data-room="${id}"] .beam`).length }), id);
      const streets = h => mine(h).filter(o => o.kind === 'street').length;
      inst.check(seen.street >= 1 && seen.beams === streets(home), `a street window shows ${seen.beams} beams and the word "Street" ${seen.street} times; openings: ${mine(home).map(o => `${o.kind} ${o.wall} ${o.at.toFixed(2)}`).join(', ')}`);
      await showPlan(page);
      await look(inst, page, 'i-added');

      // Along the wall, then around the corner.
      const window = openingIndex(home, id, 'window');
      await dragTo(inst, page, id, window, 'top', 0.3);
      home = await stored(inst, 'the window further left', h => of(h, 'window').wall === 'top' && of(h, 'window').at < 0.42);
      await dragTo(inst, page, id, window, 'bottom', 0.6);
      home = await stored(inst, 'the window around the corner', h => of(h, 'window').wall === 'bottom');
      const at = of(home, 'window').at;
      await focusOn(page, opening(id, window));
      await keys(page, 'ArrowLeft', 2);
      home = await stored(inst, 'the window moved by keys', h => of(h, 'window').at < at);
      inst.check(of(home, 'window').wall === 'bottom' && of(home, 'window').at < at - 0.02, `two presses of ArrowLeft moved the window from ${at} to ${of(home, 'window').at}`);
      await keys(page, 'ArrowLeft', 30);
      await sleep(1500);
      invariants(inst, 'after keys into the corner');

      for (let n = streets(storedHome(inst)); n; n--) {
        await focusOn(page, opening(id, openingIndex(storedHome(inst), id, 'street')));
        await keys(page, 'Delete');
        home = await stored(inst, 'a street window deleted', h => streets(h) === n - 1);
      }
      inst.check(!byName(home, room.name).window, 'no street window left, but room.window stays');
      await tool(page, 'street');
      home = await stored(inst, 'a street window again', h => of(h, 'street'));
      inst.check(!!byName(home, room.name).window, 'a street window was added, but room.window is not set');
      await tool(page, 'remove'); // the new one is selected
      home = await stored(inst, 'the street window removed by the tool', h => !of(h, 'street'));
      await showPlan(page);
      const door = openingIndex(home, id, 'door'), spot = await hitPoint(page, opening(id, door));
      if (inst.check(spot, 'the door cannot be clicked')) {
        await page.mouse.click(spot.x, spot.y);
        await tool(page, 'remove');
        await stored(inst, 'the door removed by the tool', h => !of(h, 'door'));
      }
      invariants(inst, 'after removing');

      // The entrance can be moved along its walls but not removed.
      home = storedHome(inst);
      const hall = entranceRoom(home), i = openingIndex(home, hall.id, 'entrance');
      await selectRoom(page, hall.id);
      inst.check(await read(page, card => card.querySelector('[data-tool="entrance"]').disabled), '"Entrance here" can be pressed in the room that has the entrance');
      await focusOn(page, opening(hall.id, i));
      await keys(page, 'Delete'); await keys(page, 'Backspace');
      inst.check(await read(page, card => card.querySelector('[data-tool="remove"]').hidden), '"Remove" is offered for the entrance');
      await sleep(1500);
      inst.check(!!entranceRoom(storedHome(inst)), 'Delete removed the entrance');
      await dragTo(inst, page, hall.id, i, 'top', 0.5);
      await stored(inst, 'the entrance on the top wall', h => openings(entranceRoom(h)).some(o => o.kind === 'entrance' && o.wall === 'top'));
      invariants(inst, 'entrance moved');
      await showPlan(page);
      await look(inst, page, 'i-entrance-top');
      if (room.window) {
        await selectRoom(page, id);
        await tool(page, 'street');
        await stored(inst, 'the street window the room had before', h => of(h, 'street'));
      }
      await sleep(300);
      inst.check(await evening(page) === before, 'windows, doors and moving the entrance within its room changed the lamp commands');
    },
  },
  {
    id: 'j', reset: true, title: 'editor: entrance and hub', needs: 'setup',
    async run(inst, page) {
      await openEditor(inst, page);
      let home = storedHome(inst);
      const halls = home.rooms.filter(r => r.use === 'hall'), first = entranceRoom(home);
      const otherHall = halls.find(r => r.id !== first.id), elsewhere = home.rooms.find(r => r.use !== 'hall' && r.id !== first.id);
      const way = h => JSON.stringify([h.hub, h.routine, h.detours]);
      for (const target of [otherHall, elsewhere, first].filter(Boolean)) {
        const was = storedHome(inst), picture = await evening(page);
        if (entranceRoom(was).id === target.id) continue;
        await selectRoom(page, target.id);
        await tool(page, 'entrance');
        home = await stored(inst, `the entrance in "${target.name}"`, h => entranceRoom(h).id === target.id);
        await sleep(1200);
        home = storedHome(inst);
        invariants(inst, `entrance in "${target.name}"`, was.hub);
        if (home.hub === was.hub) {
          inst.check(way(home) === way(was), `the hub stays, but moving the entrance to "${target.name}" drew a new routine`);
          inst.check(await evening(page) === picture, `the hub stays, but moving the entrance to "${target.name}" changed the lamp commands`);
        } else {
          inst.check(!same([home.routine, home.detours], [was.routine, was.detours]), `the hub changed to "${target.name}", but the routine is the old one`);
          inst.check(!home.routine.some(v => v.room === home.hub), 'the new routine stays in the new hub');
          inst.check(await evening(page) !== picture, 'the hub changed, but the evening on screen is the same');
        }
      }
      if (halls.length > 1) inst.check(home.hub !== undefined && new Set(halls.map(r => r.id)).has(home.hub), 'the hub is not a hall');
    },
  },
  {
    id: 'm', reset: true, title: 'editor: what was drawn survives reload and restart', needs: 'setup',
    async run(inst, page) {
      await openEditor(inst, page);
      const home = storedHome(inst), room = home.rooms.find(r => !r.door);
      const lamp = home.lamps.findIndex(l => l.room === room.id);
      await selectRoom(page, room.id);
      await tool(page, 'street'); await tool(page, 'window'); await tool(page, 'door');
      await focusOn(page, inRoom(room.id));
      await keys(page, 'ArrowRight', 2, true); await keys(page, 'ArrowDown', 3, true);
      // Left of everything and above it, by keys.
      await keys(page, 'ArrowLeft', 30); await keys(page, 'ArrowUp', 30);
      if (lamp >= 0) {
        await showPlan(page);
        const at = await hitPoint(page, `[data-lamp="${lamp}"]`);
        if (inst.check(at, 'the lamp cannot be grabbed')) await pull(page, at, [20, 15]);
      }
      await sleep(2000);
      invariants(inst, 'after editing');
      await press(page, '#arrange');
      await sleep(1200);
      const after = JSON.stringify(storedHome(inst)), screen = await shape(page);
      await still(page);
      const picture = await evening(page);
      await openDashboard(inst, page, '#plan [data-room]');
      await still(page);
      inst.check(same(await shape(page), screen), 'after a reload the drawn plan looks different');
      inst.check(await evening(page) === picture, 'after a reload the evening is different');
      await inst.restart();
      await openDashboard(inst, page, '#plan [data-room]');
      await still(page);
      inst.check(same(await shape(page), screen), 'after a restart the drawn plan looks different');
      inst.check(await evening(page) === picture, 'after a restart the evening is different');
      inst.check(JSON.stringify(storedHome(inst)) === after, 'reload or restart changed what is stored');
    },
  },
  {
    id: 'l', reset: true, title: 'editor: a running vacation stays as it is', needs: 'setup',
    async run(inst, page) {
      const zone = await eveningZone(inst);
      await openDashboard(inst, page, '#begin');
      await beginWave(page, zone);
      await press(page, '#begin');
      await until('the plan is stored', () => inst.stored('plan'), 10000);
      await sleep(2000);
      const plan = JSON.stringify(inst.stored('plan')), status = JSON.stringify((await inst.subscribed()).status);
      const mark = inst.commands().length;
      await still(page);
      await press(page, '#arrange');
      const home = storedHome(inst), room = home.rooms.find(r => !r.door);
      await selectRoom(page, room.id);
      await tool(page, 'window');
      await focusOn(page, inRoom(room.id));
      await keys(page, 'ArrowRight', 2, true); await keys(page, 'ArrowLeft', 5);
      const other = home.rooms.find(r => r.use === 'hall' && !r.door) ?? home.rooms.find(r => !r.door);
      await selectRoom(page, other.id);
      await tool(page, 'entrance');
      await stored(inst, 'the edits during the vacation', h => entranceRoom(h).id === other.id);
      await press(page, '#arrange');
      await until('commands go on', () => inst.commands().length > mark + 2, 45000).catch(() => inst.check(false, 'no commands after editing'));
      inst.check(JSON.stringify(inst.stored('plan')) === plan, 'editing the floor plan changed the running plan');
      inst.check(JSON.stringify((await inst.subscribed()).status) === status, 'editing the floor plan changed the status of the vacation');
      const lamps = inst.stored('plan').lamps;
      const sent = inst.commands().slice(mark);
      inst.check(sent.filter(c => c.service === 'turn_off').length < lamps.length, `editing turned lamps off: ${sent.filter(c => c.service === 'turn_off').length} turn_off commands`);
      await press(page, '#end');
      await until('the plan file is gone', () => !inst.stored('plan'), 10000);
      if (zone !== ZONE) await inst.ws.call({ type: 'config/core/update', time_zone: ZONE });
    },
  },
  {
    id: 'n', reset: true, title: 'editor: 390 px, dark, touch', needs: 'setup',
    async run(inst, page) {
      await page.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true });
      for (const scheme of ['light', 'dark']) {
        await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: scheme }]);
        await openEditor(inst, page);
        const home = storedHome(inst), room = home.rooms.find(r => !r.door);
        await showPlan(page);
        const at = await hitPoint(page, inRoom(room.id), true);
        if (!inst.check(at, `${scheme}: "${room.name}" cannot be tapped`)) continue;
        await page.touchscreen.tap(at.x, at.y);
        await inCard(page, 'selected by touch', (card, id) => card?.querySelector(`#plan [data-room="${id}"].selected`), room.id);
        await look(inst, page, `n-${scheme}-selected`);
        const buttons = await read(page, card => [...card.querySelectorAll('#tools button:not([hidden])')].map(b => {
          b.scrollIntoView({ block: 'center' });
          const r = b.getBoundingClientRect();
          return { tool: b.dataset.tool, w: Math.round(r.width), h: Math.round(r.height), reached: card.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === b, inside: r.left >= 0 && r.right <= innerWidth };
        }));
        inst.check(buttons.length === 4, `${scheme}: ${buttons.length} tools for a selected room`);
        for (const b of buttons) inst.check(b.reached && b.inside && b.h >= 24 && b.w >= 24, `${scheme}: tool "${b.tool}" is ${b.w}x${b.h} px, reachable ${b.reached}, inside ${b.inside}`);
      }
      // By finger: add a door with the tool, then drag it to another wall.
      let home = storedHome(inst);
      const room = home.rooms.find(r => !r.door), id = room.id, doors = h => openings(h.rooms.find(r => r.id === id)).filter(o => o.kind === 'door');
      const count = doors(home).length;
      const button = await inCard(page, 'door tool', card => card?.querySelector('[data-tool="door"]'));
      await button.tap();
      home = await stored(inst, 'a door added by touch', h => doors(h).length === count + 1);
      const i = openings(home.rooms.find(r => r.id === id)).length - 1, was = openings(home.rooms.find(r => r.id === id))[i];
      await showPlan(page);
      const from = await hitPoint(page, opening(id, i));
      if (inst.check(from, `the new door cannot be grabbed, it lies under ${await coveredBy(page, opening(id, i))}`)) {
        const target = was.wall === 'bottom' ? 'top' : 'bottom';
        const to = await read(page, (card, id, target) => { const r = card.querySelector(`#plan [data-room="${id}"] .wall`).getBoundingClientRect(); return { x: r.left + r.width / 2, y: target === 'top' ? r.top : r.bottom }; }, id, target);
        const scrolled = await page.evaluate(() => window.scrollY);
        await page.touchscreen.touchStart(from.x, from.y);
        for (let k = 1; k <= 8; k++) await page.touchscreen.touchMove(from.x + (to.x - from.x) * k / 8, from.y + (to.y - from.y) * k / 8);
        await page.touchscreen.touchEnd();
        await stored(inst, `the door dragged by finger to the ${target} wall`, h => openings(h.rooms.find(r => r.id === id))[i].wall === target);
        inst.check(await page.evaluate(() => window.scrollY) === scrolled, 'dragging by finger scrolled the page');
      }
      // Hit areas in real pixels; 24 is the least that WCAG 2.2 asks for.
      await showPlan(page);
      const sizes = await read(page, card => ['[data-size] rect', '[data-opening] .hit'].map(s => {
        const r = card.querySelector(`#plan ${s}`).getBoundingClientRect();
        return Math.round(Math.min(r.width, r.height));
      }));
      inst.check(sizes[0] >= 24, `at 390 px the size handle can be hit on ${sizes[0]} px only`);
      inst.check(sizes[1] >= 24, `at 390 px an opening is ${sizes[1]} px wide to hit`);

      // An opening near the lower right corner and the size handle.
      for (const [wall, key] of [['right', 'ArrowDown'], ['bottom', 'ArrowRight']]) {
        home = storedHome(inst);
        const n = openingIndex(home, id, 'door');
        await dragTo(inst, page, id, n, wall, 0.5);
        await focusOn(page, opening(id, n));
        await keys(page, key, 60);
        await sleep(1200);
        await selectRoom(page, id);
        const { gets } = await onBar(page, id, n, wall);
        inst.check(gets === 'itself', `a door at the lower right end of the ${wall} wall: a press on the drawn door goes to ${gets}`);
        inst.check(await hitPoint(page, '[data-size]'), `with a door at the ${wall} wall's lower right end the size handle cannot be hit`);
        await read(page, card => card.querySelector('ha-card').scrollIntoView());
        await shot(inst, page, `n-corner-${wall}`);
      }
      // The same with a window: dragging its middle must move the window, not resize the room.
      await reset(inst);
      await openEditor(inst, page);
      await selectRoom(page, id);
      await tool(page, 'window');
      home = await stored(inst, 'a window', h => openingIndex(h, id, 'window') >= 0);
      const w = openingIndex(home, id, 'window');
      await dragTo(inst, page, id, w, 'right', 0.5);
      await focusOn(page, opening(id, w));
      await keys(page, 'ArrowDown', 60);
      await sleep(1200);
      const sizeOf = h => { const r = h.rooms.find(r => r.id === id); return `${r.w}x${r.h}`; };
      await shot(inst, page, 'n-corner-window'); // before looking for the point: a picture of the whole page scrolls it
      const prior = storedHome(inst), spot = await onBar(page, id, w, 'right');
      await pull(page, spot, [0, -30]);
      await sleep(1500);
      const later = storedHome(inst), at = h => openings(h.rooms.find(r => r.id === id))[w].at;
      inst.check(sizeOf(later) === sizeOf(prior) && at(later) < at(prior), `dragging a window at the lower end of the right wall by its middle (the press goes to ${spot.gets}): room ${sizeOf(prior)} became ${sizeOf(later)}, window at ${at(prior).toFixed(2)} became ${at(later).toFixed(2)}`);

      // Several openings in one room.
      await reset(inst);
      await openEditor(inst, page);
      await selectRoom(page, id);
      for (const name of ['window', 'door', 'window', 'door']) await tool(page, name);
      await sleep(1500);
      home = storedHome(inst);
      const list = openings(home.rooms.find(r => r.id === id)), mine = home.rooms.find(r => r.id === id);
      const span = o => { const length = o.wall === 'left' || o.wall === 'right' ? mine.h : mine.w, half = (o.kind === 'door' ? 7 : 0.44 * length) / 2 / length; return [o.at - half, o.at + half]; };
      const on = list.flatMap((a, x) => list.slice(x + 1).map((b, y) => [a, b, x, x + 1 + y])).filter(([a, b]) => a.wall === b.wall && span(a)[0] < span(b)[1] - 1e-6 && span(b)[0] < span(a)[1] - 1e-6);
      inst.check(!on.length, `${list.length} openings in "${mine.name}": drawn over each other: ${on.map(([a, b, x, y]) => `${x} ${a.kind} and ${y} ${b.kind} on ${a.wall}`).join('; ')}`);
      await showPlan(page);
      for (let x = 0; x < list.length; x++) inst.check(await hitPoint(page, opening(id, x)), `opening ${x} (${list[x].kind} on ${list[x].wall}) cannot be hit at all, it lies under ${await coveredBy(page, opening(id, x))}`);
      await look(inst, page, 'n-dark-many');
      await press(page, '#arrange');
      await page.setViewport({ width: 1280, height: 900 });
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    },
  },
  {
    id: 'p', reset: true, title: 'start over in one window while another one saves', needs: 'setup',
    async run(inst, page) {
      const startOver = async window => {
        await openDashboard(inst, window, '#edit');
        await press(window, '#edit');
        await press(window, '#fresh');
        await inCard(window, 'the empty form', card => (card?.querySelector('.setup') && !card.querySelector('#fresh') ? card.querySelector('.setup') : null));
        for (const r of inst.home.rooms.filter(r => !r.lamps.length && r.use !== 'hall')) {
          if (await read(window, card => card.querySelector('.setup .strong').disabled)) await (await row(window, r.name, PARTS.on)).click();
        }
      };
      const other = await inst.page(inst.admin, 'other window');
      // Applying the empty form here must leave what the other window has stored meanwhile, and say so.
      const overtaken = async what => {
        await sleep(1500);
        const theirs = JSON.stringify(inst.stored('setup'));
        await page.bringToFront();
        await press(page, '.setup .strong');
        await sleep(2500);
        inst.check(JSON.stringify(inst.stored('setup')) === theirs, `"Start over" overwrote ${what}`);
        const said = await read(page, card => card.querySelector('#problem:not([hidden])')?.textContent ?? '');
        inst.check(/changed somewhere else/.test(said), `after ${what} the window that started over says "${said}" instead of its note`);
      };

      await startOver(page);
      await openDashboard(inst, other, '#edit');
      await press(other, '#play');
      let revision = inst.stored('setup').revision;
      await slide(other, 'min_gap', ...Array(7).fill('ArrowRight')); // something the form does not ask about
      await until('the other window has saved', () => inst.stored('setup').revision !== revision);
      await overtaken('a setting that a second window had saved');

      await startOver(page);
      await startOver(other);
      revision = inst.stored('setup').revision;
      await press(other, '.setup .strong');
      await until('the other window has started over', () => inst.stored('setup').revision !== revision);
      await overtaken('the new setup of a second window that had started over first');
      await shot(inst, page, 'p-overtaken');
      await other.browserContext().close();
    },
  },
  {
    id: 'q', reset: true, title: 'editor: keys during a drag, cancelled drag', needs: 'setup',
    async run(inst, page) {
      await openEditor(inst, page);
      let home = storedHome(inst);
      const room = home.rooms.find(r => !r.door), id = room.id, mine = h => openings(h.rooms.find(r => r.id === id));
      await selectRoom(page, id);
      await tool(page, 'window');
      home = await stored(inst, 'a window', h => openingIndex(h, id, 'window') >= 0);
      const i = openingIndex(home, id, 'window'), count = mine(home).length, was = mine(home)[i];
      await showPlan(page);
      const from = await hitPoint(page, opening(id, i)), unit = await scale(page, id);
      if (inst.check(from, `the window cannot be grabbed, it lies under ${await coveredBy(page, opening(id, i))}`)) {
        const upright = was.wall === 'left' || was.wall === 'right';
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(from.x + (upright ? 0 : -8 * unit), from.y + (upright ? -8 * unit : 0), { steps: 8 });
        await page.keyboard.press('Delete');
        await page.keyboard.press('Backspace');
        await page.mouse.up();
        await sleep(1500);
        const now = mine(storedHome(inst));
        inst.check(now.length === count && now[i]?.kind === 'window', `Delete while the window was dragged removed it (${count} openings became ${now.length})`);
        inst.check(now[i]?.at !== was.at || now[i]?.wall !== was.wall, 'the window did not move, so there was no drag');
      }

      // A gesture that the browser takes away has to leave everything where it was.
      await page.setViewport({ width: 1280, height: 900, hasTouch: true });
      await reset(inst);
      await openEditor(inst, page);
      await selectRoom(page, id);
      await showPlan(page);
      await sleep(1200);
      const at = await hitPoint(page, inRoom(id), true);
      if (!inst.check(at, `"${room.name}" cannot be touched`)) return;
      const before = await shape(page), data = JSON.stringify(inst.stored('setup'));
      await read(page, card => { window.__cancelled = 0; card.querySelector('#plan').addEventListener('pointercancel', () => window.__cancelled++); });
      const cdp = await page.createCDPSession();
      const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y }] });
      await touch('touchStart', at.x, at.y);
      for (let k = 1; k <= 8; k++) await touch('touchMove', at.x + 10 * k, at.y + 8 * k);
      await sleep(300);
      inst.check(!same(await shape(page), before), 'the room did not move under the finger, so there was no drag');
      await touch('touchCancel');
      await sleep(2000);
      inst.check(await page.evaluate(() => window.__cancelled) === 1, 'the browser sent no pointercancel');
      inst.check(same(await shape(page), before), 'after a cancelled drag the room is not where it was');
      inst.check(JSON.stringify(inst.stored('setup')) === data, 'a cancelled drag was saved');
      await cdp.detach();
      await page.setViewport({ width: 1280, height: 900 });
    },
  },
  {
    id: 'k', reset: true, title: 'start over: cancel, then apply', needs: 'setup',
    async run(inst, page) {
      await openDashboard(inst, page, '#edit');
      await press(page, '#play');
      await slide(page, 'min_gap', ...Array(7).fill('ArrowRight'));
      const box = await inCard(page, 'a lamp tick', card => card?.querySelector('#names input'));
      if (await box.evaluate(b => b.checked)) await box.click();
      await sleep(1800);
      const before = JSON.stringify(inst.stored('setup'));
      const fresh = async () => {
        await press(page, '#edit');
        await press(page, '#fresh');
        await inCard(page, 'the empty form', card => (card?.querySelector('.setup') && !card.querySelector('#fresh') ? card.querySelector('.setup') : null));
      };
      await fresh();
      const form = await read(page, card => ({
        note: /setting up everything anew/.test(card.textContent),
        windows: [...card.querySelectorAll('.area')].filter(r => r.querySelectorAll('input[type=checkbox]')[1].checked).length,
      }));
      inst.check(form.note, 'starting over has no note that says what it will do');
      inst.check(!form.windows, `starting over remembers ${form.windows} windows`);
      await look(inst, page, 'k-fresh-form');
      const name = inst.home.rooms.find(r => r.lamps.length).name;
      await (await row(page, name, PARTS.window)).click();
      await click(page, 'Cancel', 5000, 'button');
      await sleep(2000);
      inst.check(JSON.stringify(inst.stored('setup')) === before, '"Cancel" after "Start over" changed what is stored');

      await fresh();
      for (const r of inst.home.rooms.filter(r => !r.lamps.length && r.use !== 'hall')) {
        const disabled = await read(page, card => card.querySelector('.setup .strong').disabled);
        if (disabled) await (await row(page, r.name, PARTS.on)).click();
      }
      await press(page, '.setup .strong');
      await until('the new setup is stored', () => JSON.stringify(inst.stored('setup')) !== before, 8000);
      await sleep(1000);
      const { home, params } = inst.stored('setup'), old = JSON.parse(before);
      inst.check(home.rooms.every(r => r.w === 45 && r.h === 33), `after starting over sizes are kept: ${home.rooms.map(r => `${r.w}x${r.h}`)}`);
      inst.check(home.rooms.flatMap(openings).length === 1 && home.rooms.flatMap(openings)[0].kind === 'entrance', `after starting over openings are kept: ${JSON.stringify(home.rooms.flatMap(openings).map(o => o.kind))}`);
      inst.check(!home.lamps.some(l => l.muted && inst.devices.find(d => d.name === l.name && !d.unavailable)), 'after starting over a lamp is still unticked');
      inst.check(params.min_gap !== old.params.min_gap, `after starting over the settings are kept (min_gap ${params.min_gap})`);
      invariants(inst, 'after starting over');
    },
  },
  {
    id: 'o', title: 'update from the version before the editor', needs: 'setup',
    async run(inst, page) {
      const picture = async () => (await (await inCard(page, 'plan', card => card?.querySelector('#plan'))).screenshot({ encoding: 'base64' }));
      const snap = async name => {
        await openDashboard(inst, page, '#plan [data-room]');
        await still(page);
        await showPlan(page);
        await sleep(500);
        await shot(inst, page, name);
        return { evening: await evening(page), plan: await picture() };
      };
      await openDashboard(inst, page, '#plan [data-room]');
      await sleep(1500);
      const data = JSON.stringify(inst.stored('setup'));
      inst.check(!storedHome(inst).rooms.some(r => r.openings), 'the older version already stores openings, so this is no update');
      inst.check(storedHome(inst).rooms.some(r => r.window) && storedHome(inst).rooms.some(r => r.door), 'the old home has no window or no door');
      const old = await snap('o-old');
      inst.restarting = inst.restarted = true;
      await inst.stop();
      const target = join(inst.config, 'custom_components', DOMAIN);
      rmSync(target, { recursive: true });
      cpSync(join(WORK, 'component'), target, { recursive: true });
      await inst.start();
      await sleep(300);
      inst.restarting = false;
      const now = await snap('o-new');
      inst.check(await read(page, card => !!card.querySelector('#tools')), 'after the update the browser still runs the old card');
      inst.check(now.evening === old.evening, 'after the update the evening is planned differently');
      const differ = await page.evaluate(async (a, b) => {
        const [p, q] = await Promise.all([a, b].map(async s => createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob())));
        if (p.width !== q.width || p.height !== q.height) return `size ${p.width}x${p.height} became ${q.width}x${q.height}`;
        const [x, y] = [p, q].map(img => { const c = new OffscreenCanvas(p.width, p.height).getContext('2d'); c.drawImage(img, 0, 0); return c.getImageData(0, 0, p.width, p.height).data; });
        let n = 0;
        for (let i = 0; i < x.length; i += 4) if (Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]) > 30) n++;
        return n / (p.width * p.height);
      }, old.plan, now.plan);
      inst.check(typeof differ === 'number' && differ < 0.002, `after the update the plan looks different: ${typeof differ === 'number' ? `${(differ * 100).toFixed(2)} % of the pixels` : differ}`);
      await press(page, '#arrange');
      await press(page, '#arrange');
      await sleep(1500);
      inst.check(JSON.stringify(inst.stored('setup')) === data, 'opening the new card, and its editor, rewrote the stored home without an edit');
      // The first edit writes the old flags as openings.
      await press(page, '#arrange');
      const home = storedHome(inst), room = home.rooms.find(r => r.window);
      await selectRoom(page, room.id);
      await tool(page, 'door');
      const after = await stored(inst, 'a door in the old home', h => openings(h.rooms.find(r => r.id === room.id)).length === 2);
      inst.check(openings(after.rooms.find(r => r.id === room.id)).some(o => o.kind === 'street' && o.wall === 'left'), 'the old street window is gone after the first edit');
      await focusOn(page, inRoom(room.id));
      await keys(page, 'ArrowRight', 1, true);
      await sleep(1500);
      const all = storedHome(inst);
      inst.check(all.rooms.some(r => r.door) && all.rooms.some(r => r.window), 'the first edit lost the entrance or the window');
      await press(page, '#arrange');
    },
  },
  {
    id: 'g', title: 'remove, card, add again',
    async run(inst, page) {
      // Remove in the middle of a vacation where there is one to start: nothing may stay on.
      let plan = null, zone = ZONE;
      const on = async () => { const states = await inst.states(); return plan.lamps.filter(id => states.get(id)?.state === 'on'); };
      inst.check(inst.stored('setup') || !hasLamps(inst.home), 'there is no setup to start a vacation with');
      if (inst.stored('setup')) {
        zone = await eveningZone(inst);
        await openDashboard(inst, page, '#begin');
        await beginWave(page, zone);
        await press(page, '#begin');
        await until('a vacation runs', () => inst.stored('plan'), 10000).then(() => { plan = inst.stored('plan'); }, () => inst.check(false, 'could not start a second vacation'));
        if (plan) await until('a lamp of the plan goes on', async () => (await on()).length, 20000).catch(() => {});
      }
      // A second window that stays open while the integration goes away.
      const open = await inst.page(inst.admin, 'open window');
      await openDashboard(inst, open);
      await page.bringToFront();
      await visit(inst, page, `/config/integrations/integration/${DOMAIN}`);
      await sleep(1500);
      const menu = await until('the menu of the entry', async () => (await page.evaluateHandle(() => {
        const entry = window.__all('ha-config-entry-row')[0];
        return entry ? window.__all('ha-icon-button', entry.shadowRoot).sort((a, b) => { const [p, q] = [a, b].map(e => e.getBoundingClientRect()); return p.y - q.y > 8 ? 1 : q.y - p.y > 8 ? -1 : q.x - p.x; })[0] : null;
      })).asElement());
      await menu.click();
      await click(page, 'Delete', 5000, 'ha-dropdown-item, ha-md-menu-item, ha-list-item');
      if (plan) inst.check((await on()).length, 'no lamp of the plan is on when the integration is removed: nothing to prove that removing turns it off');
      await click(page, 'Delete', 5000, 'ha-button');
      await until('the entry is gone', async () => !(await inst.entries()).length);
      await sleep(1500);
      inst.check(!inst.files().length, `left in .storage after removing: ${inst.files()}`);
      if (plan) inst.check(!(await on()).length, `on after removing during a vacation: ${await on()}`);
      if (zone !== ZONE) await inst.ws.call({ type: 'config/core/update', time_zone: ZONE });
      const says = async (p, name) => {
        const text = await until('the card says something', () => read(p, card => card?.querySelector('ha-card')?.textContent), 8000).catch(() => '');
        inst.check(/does not answer/.test(text), `${name}: after removal the card shows "${text.slice(0, 120)}" instead of saying that the integration is not there`);
      };
      // A window that stayed open may still show the old card. It must not pretend that anything works.
      await open.bringToFront();
      await sleep(1000);
      await shot(inst, open, 'g-open-window');
      const stale = await read(open, card => ({
        missing: /does not answer/.test(card.textContent), running: /vacation (runs|is running)/i.test(card.textContent),
        button: card.querySelector('#vacation-end:not([hidden]) #end') ? '#end' : card.querySelector('#vacation-form:not([hidden]) #begin:not([disabled])') ? '#begin' : null,
      }));
      inst.check(!stale.running, 'the window that stayed open still says that a vacation is running after the integration is gone');
      inst.check(stale.missing, 'the window that stayed open does not say that the integration is gone');
      if (!stale.missing) {
        notes.push(`${inst.home.id}: a window that was open during the removal still shows the old card until it is reloaded`);
        if (stale.button) {
          await press(open, stale.button);
          await until('an error', () => read(open, card => /did not work/.test(card.textContent)), 8000).catch(() => inst.check(false, `${stale.button} in the stale window gives no error`));
          await shot(inst, open, 'g-open-window-pressed');
          inst.check(!inst.files().length, `the stale window wrote ${inst.files()}`);
        }
      }
      // The refused command is what is expected here.
      open.removeAllListeners('console');
      await open.browserContext().close();
      await openDashboard(inst, page).catch(() => {});
      await sleep(1500);
      await shot(inst, page, 'g-removed');
      await says(page, 'dashboard opened after removal');
      inst.check(!inst.files().length, `files came back after removing: ${inst.files()}`);

      inst.collect(); // what was said until here must not be excused by the filter below
      await inst.restart();
      inst.check(!inst.files().length, `left in .storage after removing and a restart: ${inst.files()}`);
      await visit(inst, page, `/vl-test/0`);
      await sleep(3000);
      await shot(inst, page, 'g-removed-restarted');
      const text = await page.evaluate(() => window.__all('hui-error-card, vacation-light-card').map(c => c.shadowRoot?.textContent || c.textContent).join(' ').replace(/\s+/g, ' ').trim());
      notes.push(`${inst.home.id}: after removal and restart the dashboard shows: "${text.replace(/:host[^}]*}/g, '').slice(0, 160)}"`);
      inst.problems = inst.problems.filter(p => !/Custom element.*vacation-light-card/.test(p));

      await addIntegration(inst, page);
      await click(page, 'Submit');
      await until('added again', async () => (await inst.entries())[0]?.state === 'loaded');
      await openDashboard(inst, page, '.setup');
      inst.check((await inst.subscribed()).setup === null && !inst.stored('setup') && !inst.stored('plan'), 'adding it again does not start from zero');
      const ticked = await read(page, card => [...card.querySelectorAll('.area')].filter(r => r.querySelectorAll('input[type=checkbox]')[1].checked).length);
      inst.check(!ticked, 'the new form remembers windows of the old setup');
    },
  },
];

/* ---------- run ---------- */
const hasLamps = home => home.rooms.some(r => r.lamps.length);
// A list from the environment; a name that does not exist is a mistake, not an empty choice.
function chosen(variable, known) {
  const wanted = process.env[variable]?.split(',');
  const unknown = wanted?.filter(id => !known.includes(id));
  if (unknown?.length) throw new Error(`${variable}: there is no "${unknown.join('", "')}"; there are ${known.join(', ')}`);
  return wanted;
}
const onlySteps = chosen('STEPS', STEPS.map(s => s.id)), onlyHomes = chosen('HOMES', HOMES.map(h => h.id));
let ran = 0;
async function runHome(home) {
  const inst = new Instance(home), table = new Map();
  results.set(home.id, table);
  // What a home is not meant to run does not appear; "n/a" is left for a home without lamps.
  const steps = STEPS.filter(s => (!onlySteps || onlySteps.includes(s.id)) && (!home.only || home.only.includes(s.id)) && (s.id !== 'o' || home.old));
  let page;
  try {
    inst.fails = [];
    table.set('start', inst.fails);
    await inst.prepare();
    await inst.start();
    await inst.furnish();
    const components = (await inst.ws.call({ type: 'get_config' })).components;
    for (const bad of ['zeroconf', 'ssdp', 'dhcp', 'bluetooth', 'usb', 'default_config', 'cloud']) inst.check(!components.includes(bad), `${bad} is loaded`);
    inst.check(!/Setting up (zeroconf|ssdp|dhcp|bluetooth|usb|default_config)\b/.test(readFileSync(inst.log, 'utf8')), 'the log sets up a discovery integration');
    await inst.browser();
    page = await inst.page(inst.admin, 'admin');
    inst.collect();
    for (const step of steps) {
      inst.fails = [];
      table.set(step.id, inst.fails);
      if (step.needs === 'setup' && !inst.stored('setup')) {
        if (hasLamps(home)) inst.check(false, `step ${step.id} could not run: there is no setup (step b did not run or did not get through)`);
        else table.set(step.id, null);
        continue;
      }
      ran++;
      console.log(`[${home.id}] step ${step.id}: ${step.title}`);
      try {
        await page.bringToFront();
        if (step.reset) {
          await page.setViewport({ width: 1280, height: 900 });
          await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
          await reset(inst);
        }
        await step.run(inst, page);
        if (step.id === 'b') inst.pristine = inst.stored('setup');
      } catch (err) {
        inst.check(false, `step ${step.id} broke off: ${err.message.split('\n')[0]}`);
        await shot(inst, page, `${step.id}-broke-off`).catch(() => {});
      }
      inst.collect();
    }
  } catch (err) {
    (inst.fails ??= []).push(`did not get going: ${err.stack}`);
    console.log(`[${home.id}] ${err.stack}`);
  } finally {
    await inst.chrome?.close().then(() => unlinkSync(join(WORK, 'pids', `chrome-${home.id}`)), () => {});
    await inst.stop().catch(err => { inst.fails.push(err.message); });
    if (page) {
      inst.fails = [];
      table.set('end', inst.fails);
      inst.collect();
    }
  }
}

// A run that hangs is a failed run.
setTimeout(() => { console.log('run took longer than 15 minutes'); process.exit(3); }, 15 * 60e3).unref();

// The upgrade needs the older component; without it, asking for that home by name is a failure.
const homes = HOMES.filter(h => onlyHomes ? onlyHomes.includes(h.id) : !h.old || process.env.OLD);
if (!homes.length) throw new Error('no home to test');
const began = Date.now();
await Promise.all(homes.map(runHome));

let failed = 0;
const columns = ['start', ...STEPS.map(s => s.id), 'end'].filter(id => homes.some(h => results.get(h.id).has(id)));
console.log(`\n${'step'.padEnd(6)}${homes.map(h => h.id.padEnd(13)).join('')}`);
for (const id of columns) {
  console.log(`${id.padEnd(6)}${homes.map(h => {
    const fails = results.get(h.id).get(id);
    return (fails === undefined ? '-' : fails === null ? 'n/a' : fails.length ? `FAIL ${fails.length}` : 'ok').padEnd(13);
  }).join('')}`);
}
console.log('\nfailures:');
for (const [home, table] of results) for (const [step, fails] of table) for (const fail of fails ?? []) { failed++; console.log(`  ${home} ${step}: ${fail}`); }
if (!ran) { failed++; console.log('  no step ran at all'); }
console.log(`\nnotes:\n  ${[...new Set(notes)].join('\n  ')}`);
console.log(`\n${failed} failures, ${Math.round((Date.now() - began) / 1000)} s`);
writeFileSync(join(WORK, 'results.json'), JSON.stringify([...results].map(([h, t]) => [h, [...t]]), null, 1));
process.exit(failed ? 1 : 0);
