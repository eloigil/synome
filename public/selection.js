// Shared selection state: one graph node (its Relate element id) or null. Any pane calls select();
// any pane listens for 'change'. `source` names the pane that selected, so it can skip echoing itself.
export const selection = new EventTarget();
selection.id = null;

export function select(id, source = null) {
  if (id === selection.id) return;
  selection.id = id;
  selection.dispatchEvent(new CustomEvent('change', { detail: { id, source } }));
}
