// The part of the card that starts and ends the vacation. It is all that people see who do not manage Home Assistant.
import { el } from './dom.js';
import { MAX_NIGHTS, MIN_RANDOM, datesBetween, later, reason, today } from './vacation.js';

// card: { hass, t, language, chosen }, chosen keeps the dates while the card draws itself again.
// offer: { stops(dates), notes(dates), draft(dates) }, missing for people who may only end a vacation.
export function vacationPanel(card, status, offer) {
  const { t, language } = card, now = () => today(card.hass.config.time_zone);
  const dateText = date => new Date(date).toLocaleDateString(language, { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'long' });
  let busy = false, failure = '', shown;

  const date = (id, value) => el('input', { type: 'date', id, value, onchange: () => { card.chosen = { first: first.value, last: last.value }; failure = ''; draw(); } });
  const first = date('first', card.chosen?.first ?? now()), last = date('last', card.chosen?.last ?? later(now(), 6));
  const begin = el('button', { type: 'button', className: 'strong', id: 'begin', textContent: t('begin') });
  const end = el('button', { type: 'button', className: 'strong', id: 'end', textContent: t('end') });
  const form = el('div', { className: 'actions', id: 'vacation-form' }, el('label', {}, `${t('first_night')} `, first), el('label', {}, `${t('last_night')} `, last), begin);
  const texts = el('div', { id: 'vacation-notes', role: 'status' });
  const ending = el('div', { className: 'actions', id: 'vacation-end' }, end);
  const node = el('section', { className: 'vacation', ariaLabel: t('vacation') }, el('h2', { textContent: t('vacation') }), form, texts, ending);

  const dates = () => datesBetween(first.value, last.value, now());
  const say = key => t(key, { n: key === 'vacation_random' ? MIN_RANDOM * 100 : MAX_NIGHTS });
  function draw() {
    const stops = [], notes = [];
    if (status) {
      const { nights: n, first: from, last: to } = status;
      notes.push(n === 1 ? t('running_one', { last: dateText(to) }) : t('running', { first: dateText(from), last: dateText(to), n }), t(offer ? 'running_hint' : 'running_guest'));
    } else if (!offer) notes.push(t('guest'));
    else {
      const chosen = dates();
      stops.push(...offer.stops(chosen).map(say));
      notes.push(t('vacation_hint'), ...(chosen[0] === now() ? [t('vacation_now')] : []), ...offer.notes());
    }
    form.hidden = !!status || !offer;
    ending.hidden = !status;
    begin.disabled = busy || stops.length > 0;
    end.disabled = busy;
    if (failure) stops.unshift(failure);
    const next = JSON.stringify([stops, notes]);
    if (next === shown) return; // a screen reader would read it all again
    shown = next;
    texts.replaceChildren(...stops.map(text => el('p', { className: 'stop', textContent: text })), ...notes.map(text => el('p', { textContent: text })));
  }
  async function ask(message) {
    busy = true; failure = ''; draw();
    try { await card.hass.callWS(message()); } catch (err) { failure = t('start_failed', { error: reason(err, t) }); }
    busy = false;
    if (!node.isConnected) return;
    draw();
    (status ? end : begin).focus(); // the button that was pressed may be gone
  }
  begin.onclick = () => {
    draw(); // midnight may have passed
    if (!begin.disabled) ask(() => {
      const { plan, problem } = offer.draft(dates());
      if (problem) throw new Error(say(problem));
      return { type: 'vacation_light/start', plan };
    });
  };
  end.onclick = () => ask(() => ({ type: 'vacation_light/stop' }));
  draw();
  return {
    node, draw,
    clear() { failure = ''; draw(); }, // after a change of the evening
    status(next) {
      if (JSON.stringify(next) === JSON.stringify(status)) return;
      status = next; failure = ''; draw();
    },
  };
}
