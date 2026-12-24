// The dashboard card: connects to the integration and shows a message, the form or the simulator.
import { el } from './dom.js';
import { Engine } from './engine.js';
import { setupForm } from './form.js';
import { translator } from './i18n.js';
import { Keeper, OVERTAKEN } from './keeper.js';
import { vacationPanel } from './panel.js';
import { answered, buildHome, firstParams } from './setup.js';
import { simulator } from './simulator.js';
import { STYLE } from './style.js';
import { reason } from './vacation.js';

const RETRY = 10000; // ms until the next try to connect

// All cards of the page share one keeper. Whenever a lost connection is back, Home Assistant puts a new card in place
// of the old one, and that must lose neither a change that waits nor the note that says why it is not saved.
const cards = new Set();
let page; // Home Assistant's object, as the last card got it
const keeper = new Keeper(save => page.callWS({ type: 'vacation_light/save', ...save }), () => cards.forEach(card => card.update()));
// A lost connection has ended the subscription already.
const leave = stop => stop?.().catch(() => {});
// Settings of an older version get what is new.
const complete = p => ({ ...Engine.DEFAULTS, ...p, ...Object.fromEntries(['motion', 'dim', 'wave'].map(k => [k, { ...Engine.DEFAULTS[k], ...p?.[k] }])) });

class VacationLightCard extends HTMLElement {
  #hass; #view; #shown; #status; #retry; #turn; #stop;
  #editing = false;
  routes = {}; // how an integration reaches its lamps, if through a cloud or if it does not tell

  constructor() { super(); this.attachShadow({ mode: 'open' }); }
  setConfig() {}
  getCardSize() { return 20; }
  getGridOptions() { return { columns: 'full' }; }
  static getStubConfig() { return {}; }

  get hass() { return this.#hass; }
  set hass(hass) {
    const first = !this.#hass;
    this.#hass = page = hass;
    if (first && this.isConnected) this.#open();
    this.#view?.refresh?.();
  }
  get language() { return this.#hass.locale?.language || this.#hass.language; }
  connectedCallback() { if (this.#hass) this.#open(); }

  #open() {
    this.t = translator(this.language);
    cards.add(this);
    this.#hass.connection.addEventListener('ready', this.#again);
    addEventListener('pagehide', this.#leave);
    this.#subscribe();
  }
  #again = () => { this.#stop = null; this.#subscribe(); }; // after a lost connection
  #leave = () => keeper.flush(true);
  async #subscribe() {
    const turn = this.#turn = {};
    clearTimeout(this.#retry);
    await this.#ask();
    if (turn !== this.#turn) return;
    try {
      const stop = await this.#hass.connection.subscribeMessage(data => { if (turn === this.#turn) this.#receive(data); }, { type: 'vacation_light/subscribe' }, { resubscribe: false });
      if (turn !== this.#turn) { leave(stop); return; }
      this.#stop = stop;
    } catch {
      if (turn !== this.#turn) return;
      if (!this.#view) this.#message('missing');
      this.#retry = setTimeout(() => this.#subscribe(), RETRY); // Home Assistant may still be starting
    }
  }
  // Ask every integration with lamps how it reaches them, again if it did not answer the last time.
  async #ask() {
    const platforms = new Set(Object.values(this.#hass.entities).filter(e => e.entity_id.startsWith('light.')).map(e => e.platform));
    await Promise.all([...platforms].filter(p => (this.routes[p] ?? 'unknown') === 'unknown').map(async integration => {
      const { iot_class: way } = await this.#hass.callWS({ type: 'manifest/get', integration }).catch(() => ({}));
      this.routes[integration] = !way ? 'unknown' : way.startsWith('cloud') ? 'cloud' : '';
    }));
  }
  disconnectedCallback() {
    this.#turn = null;
    clearTimeout(this.#retry);
    cards.delete(this);
    this.#leave();
    this.#hass?.connection.removeEventListener('ready', this.#again);
    removeEventListener('pagehide', this.#leave);
    leave(this.#stop);
    this.#stop = null;
    this.#editing = false;
    this.#clear();
  }

  #receive(data) {
    if (!data) { this.#removed(); return; }
    const { setup, status } = data;
    keeper.receive(setup);
    this.#status = status;
    if (this.#view) this.#view.status?.(status); else this.#show();
    this.update();
  }
  // Somebody has removed the integration. It may be added again.
  #removed() {
    this.#turn = null;
    leave(this.#stop);
    this.#stop = null;
    this.#editing = false;
    this.#message('missing');
    this.#retry = setTimeout(() => this.#subscribe(), RETRY);
  }
  // Show what the keeper has now. A form that changes a flat stays open until somebody is done with it.
  update() {
    if (!this.#view) return; // Home Assistant has not told this card anything yet
    if (keeper.setup !== this.#shown && !this.#editing) this.#show();
    const { trouble } = keeper;
    this.#view.problem?.(!trouble ? '' : trouble === OVERTAKEN ? this.t('overtaken') : this.t('save_failed', { error: reason(trouble, this.t) }));
  }
  #clear() {
    this.#view?.close?.();
    this.#view = null;
    this.shadowRoot.replaceChildren(el('style', { textContent: STYLE }));
  }
  #message(key) {
    this.#clear();
    this.shadowRoot.append(el('ha-card', {}, this.t(key)));
  }
  #show() {
    const setup = this.#shown = keeper.setup;
    this.#clear();
    if (!this.#hass.user.is_admin) { // Home Assistant tells them the status only
      this.#view = vacationPanel(this, this.#status);
      this.shadowRoot.append(el('ha-card', {}, this.#view.node));
    } else if (setup) {
      this.#view = simulator(this.shadowRoot, this, { home: setup.home, params: complete(setup.params) }, this.#status);
    } else this.#form();
  }
  #form() {
    this.#clear();
    this.#view = {};
    const close = id => { this.#editing = false; this.#show(); this.update(); this.#focus(`#${id}`); };
    const opened = keeper.setup, before = opened?.home;
    setupForm(this.shadowRoot, this, before, (areas, fresh) => {
      const { setup } = keeper; // may have changed in another window meanwhile
      // The form shows old answers: theirs stay. Starting over would discard everything else they have changed as well.
      if (setup && (fresh ? setup !== opened : answered(setup.home) !== answered(before))) keeper.trouble = OVERTAKEN;
      else {
        const old = fresh ? undefined : setup; // starting over takes nothing with it
        this.save({ home: buildHome(areas, old?.home), params: complete(old ? old.params : firstParams()) });
      }
      close('play');
    }, () => close('edit'));
  }
  edit = async () => {
    this.#editing = true;
    await this.#ask(); // a lamp may have come from a new integration since
    if (!this.#editing) return; // the card is gone
    this.#form();
    this.#focus('.areas input');
  };
  // The button that was pressed is gone. A new ha-card shows its content only after it has drawn itself.
  #focus(selector) { requestAnimationFrame(() => this.shadowRoot.querySelector(selector)?.focus()); }

  save(setup) {
    this.#shown = setup; // already
    keeper.save(setup);
    cards.forEach(card => card.update());
  }
}

if (!customElements.get('vacation-light-card')) {
  customElements.define('vacation-light-card', VacationLightCard);
  const t = translator(document.documentElement.lang || navigator.language);
  (window.customCards ||= []).push({ type: 'vacation-light-card', name: t('card'), description: t('card_about') });
}
