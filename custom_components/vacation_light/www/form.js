// The form that turns Home Assistant's areas into the flat.
import { el } from './dom.js';
import { USES, survey } from './setup.js';

// card as in simulator.js; before: the flat so far, if there is one; done(areas), cancel().
export function setupForm(root, card, before, done, cancel) {
  const { t } = card, areas = survey(card.hass, card.routes, before).filter(a => a.lamps.length || a.sensors.length || a.on);
  const ready = () => { const on = areas.filter(a => a.on); return on.length > 1 && on.some(a => a.lamps.length); };
  const apply = el('button', { type: 'button', className: 'strong', textContent: t('setup_done'), onclick: () => done(areas) });
  const note = el('p');
  const check = () => { apply.disabled = !ready(); note.textContent = !areas.some(a => a.lamps.length) ? t('setup_none') : ready() ? t('setup_off') : t('setup_few'); };

  const choice = (label, value, options, set) => {
    const select = el('select', { onchange: () => set(select.value) }, ...options.map(([id, name]) => el('option', { value: id, textContent: name })));
    select.value = value;
    return el('label', { className: 'choice' }, label, select);
  };
  const tick = (label, value, set) => {
    const box = el('input', { type: 'checkbox', checked: value, onchange: () => set(box.checked) });
    return el('label', {}, box, label);
  };
  const rows = areas.map(a => {
    const lamps = a.lamps.map(l => l.why ? `${l.name} (${t(`why_${l.why}`)})` : l.name).join(', ');
    const details = [
      choice(t('use'), a.use, USES.map(use => [use, t(use)]), use => { a.use = use; }),
      tick(t('window'), a.window, on => { a.window = on; }),
      choice(t('sensor'), a.motion, [['', t('no_sensor')], ...a.sensors.map(s => [s.id, s.name])], id => { a.motion = id; }),
    ];
    const row = el('div', { className: 'area', role: 'group', ariaLabel: a.name }), draw = () => {
      row.classList.toggle('off', !a.on);
      for (const d of details) d.querySelector('input, select').disabled = !a.on;
      check();
    };
    const name = tick(a.name, a.on, on => { a.on = on; draw(); });
    name.className = 'name';
    row.append(name, ...details, el('small', { textContent: lamps || t('no_lamps') }));
    draw();
    return row;
  });
  check();
  const actions = el('div', { className: 'actions' }, apply, ...(before ? [el('button', { type: 'button', textContent: t('cancel'), onclick: cancel })] : []));
  root.append(el('ha-card', {}, el('div', { className: 'app setup' }, el('h2', { textContent: t('setup') }), el('p', { textContent: t('setup_text') }), el('div', { className: 'areas' }, ...rows), note, actions)));
}
