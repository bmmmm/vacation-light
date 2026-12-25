# Privacy

- The integration needs no internet, no account and no extra package.
- Real evenings are read only after you select them. They stay in the browser
  window and are gone when you leave the page. Home Assistant refuses to store
  them.
- A plan made from real evenings needs at least 40 % chance. At 40 % the whole
  evening moves by up to six minutes and every stay in a room gets a little
  longer or shorter, while the evening keeps its length. The numbers for this
  are drawn at random and forgotten with the page, so nobody can calculate the
  real times from the plan. A part of them stays the same for every night that
  follows the same evening: the average of many nights is off as well. Selecting
  the real evenings again draws new numbers. Somebody who collects several plans
  made from the same evenings, for example from old backups, gets closer to the
  real times with every plan.
- Such a plan still resembles your evenings: whoever reads it learns roughly when
  you come home and go to bed. More chance blurs more, the invented routine tells
  nothing about you.
- Until it is played, the plan is a file in Home Assistant's storage and
  therefore in its backups. Every night is deleted an hour after its last
  command or when the next one begins, the rest when you end the vacation or
  remove the integration. Old backups keep what they had.
- Rooms, lamps and settings are stored as well and sent to administrators only.
  Everybody else who is logged in sees whether a vacation is running, its first
  and last evening, the button that ends it and whether a lamp does not follow the
  plan. Which lamp that is stands in the log only.
- No log line, state or event of this integration says when something will
  happen. The history of your lamps shows afterwards when they were on, as for
  every other lamp.
- Lamps that go through their maker's cloud are marked and start switched off:
  the maker sees every command. The same goes for lamps whose integration does
  not say how it reaches them.
- The files of the card can be read without a login, like those of every card.
  They hold program code only, nothing about your home. But the login page of
  Home Assistant loads them too: whoever can open it sees that this integration
  is installed, not whether a vacation is running.
