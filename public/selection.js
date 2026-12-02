// Shared selection state. Any pane calls select(); any pane listens for 'change'.
export const selection = new EventTarget();
selection.meshId = null;

export function select(meshId) {
  if (meshId === selection.meshId) return;
  selection.meshId = meshId;
  selection.dispatchEvent(new CustomEvent('change', { detail: { meshId } }));
}
