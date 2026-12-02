// Shared selection state: one graph node (its Relate element id) or null. Any pane calls select();
// any pane listens for 'change'. `source` names the pane that selected, so it can skip echoing itself.
export const selection = new EventTarget();
selection.id = null;

export function select(id, source = null) {
  if (id === selection.id) return;
  selection.id = id;
  selection.dispatchEvent(new CustomEvent('change', { detail: { id, source } }));
}

// Requests for the Explore tab ({ mode: 'whatif' | 'traceback', id, dir: 'high' | 'low' }), and the 3D parts (mesh ids)
// of a path for the body to highlight together without moving the camera ({ meshes }); a later select() replaces it.
export const explore = (detail) => selection.dispatchEvent(new CustomEvent('explore', { detail }));
export const showPath = (meshes) => selection.dispatchEvent(new CustomEvent('path', { detail: { meshes } }));
