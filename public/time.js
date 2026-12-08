// Shared "as of" date: the body, graph and records show the person as of this day (YYYY-MM-DD). asOf.state is the
// server's state of the person on that day (/api/state). Any pane calls setAsOf() or recordsChanged(); every pane
// listens for 'change' and reads asOf.date and asOf.state.
import { getJson } from './util.js';

export const today = () => new Date().toLocaleDateString('en-CA');
export const asOf = new EventTarget();
asOf.date = today();
asOf.state = null;
asOf.none = false; // no date chosen: everything reads as of today, and the body shows no tint

let request = 0, timer = 0, recordsDirty = false;
// detail.records: true when records changed (lists reload), false when only the date moved.
async function refresh(records = false) {
  const mine = ++request;
  recordsDirty ||= records; // a newer date move must not swallow a records change
  try {
    const state = await getJson(`/api/state?date=${asOf.date}`);
    if (mine !== request) return;
    asOf.state = state;
    const detail = { records: recordsDirty };
    recordsDirty = false;
    asOf.dispatchEvent(new CustomEvent('change', { detail }));
  } catch (err) { console.warn(err.message); }
}

// Moving the slider fires often: fetch once it settles a little.
export function setAsOf(date, none = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
  asOf.none = none;
  asOf.date = date > today() ? today() : date;
  clearTimeout(timer);
  timer = setTimeout(() => refresh(false), 80);
}

export const clearAsOf = () => setAsOf(today(), true);

// After a save, edit or delete.
export const recordsChanged = () => refresh(true);
