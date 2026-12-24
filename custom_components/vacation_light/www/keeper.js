// Keeps rooms and settings the same on this page and in Home Assistant. No DOM.
// Every save names the revisions it is based on. Home Assistant refuses it if somebody else has saved since:
// theirs stays, whatever waited here, for the pause or for the connection, is gone, and the card says so.
const QUIET = 800; // ms without a further change before saving
export const OVERTAKEN = 'overtaken';

export class Keeper {
  setup = null; // what the cards show: { home, params }, or null as long as nothing is set up
  trouble; // why the last change made here is not saved: the error or OVERTAKEN. If only the answer got lost before
    // somebody else went on from that change, it says OVERTAKEN as well: nobody here can tell.
  #known = []; // the revisions Home Assistant may have as far as we know: what it told, and what was sent since
  #mine; // the revision of the last change made here, undefined until it is sent
  #waiting = false; // whether it still has to be sent
  #open = 0; // saves without an answer
  #timer; #send; #changed;

  // send({ setup, revision, before }) saves; changed() is called after every answer.
  constructor(send, changed) { this.#send = send; this.#changed = changed; }

  save(setup) {
    this.setup = setup;
    this.#mine = undefined;
    this.#waiting = true;
    if (this.trouble === OVERTAKEN) this.trouble = undefined; // seen
    this.#later();
  }

  // What Home Assistant has now.
  receive(told) {
    const { revision = null, ...setup } = told || {};
    if (this.#known.includes(revision)) {
      if (this.#open || !this.#waiting) return; // the answers are still to come, or there is nothing to do
      this.#known = [revision];
      if (revision === this.#mine) { this.#waiting = false; this.trouble = undefined; } // it had arrived, only its answer got lost
      else if (this.trouble) this.flush(); // the connection is back
      return;
    }
    if (this.#waiting || this.#open) this.trouble = OVERTAKEN;
    this.setup = told ? setup : null;
    this.#known = [revision];
    this.#waiting = false;
  }

  // Send now what is waiting, one after the other; leaving: the page closes, there is no later.
  async flush(leaving = false) {
    if (!this.#waiting || (this.#open && !leaving)) return;
    const { setup } = this, before = [...this.#known], revision = crypto.getRandomValues(new Uint32Array(2)).join('-');
    this.#known.push(revision);
    this.#mine = revision;
    this.#waiting = false;
    this.#open++;
    let failure;
    try { await this.#send({ setup, revision, before }); } catch (err) { failure = err; }
    this.#open--;
    if (this.#known.includes(revision)) { // else somebody else's came in between
      if (!failure) this.#known.splice(0, this.#known.indexOf(revision));
      else if (this.#mine === revision) this.#waiting = true; // goes out with the next change or once the connection is back
      this.trouble = (failure?.error || failure)?.code === 'outdated' ? OVERTAKEN : failure;
    }
    if (this.#mine !== revision) this.#later(); // something has changed in the meantime
    this.#changed();
  }
  #later() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.flush(), QUIET);
  }
}
