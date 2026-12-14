'use strict';

// API keys shared by every Arivali app. They live in this browser's localStorage under one
// entry, so a key entered on the home page (or in any app) is available to all of them.
// The Dialogue app reads and writes the same entry.
const ArivaliKeys = (() => {
  const LS = 'arivali.keys';
  const NAMES = ['anthropic', 'openai', 'elevenlabs'];

  function get() {
    try {
      const v = JSON.parse(localStorage.getItem(LS) || '{}');
      return v && typeof v === 'object' ? v : {};
    } catch {
      return {};
    }
  }

  // Merge `partial` into the stored keys. Empty strings remove a key.
  function set(partial) {
    const keys = { ...get() };
    for (const [k, v] of Object.entries(partial)) {
      const t = (v || '').trim();
      if (t) keys[k] = t;
      else delete keys[k];
    }
    try {
      if (Object.keys(keys).length) localStorage.setItem(LS, JSON.stringify(keys));
      else localStorage.removeItem(LS);
    } catch (e) {
      console.warn('Could not save keys', e);
    }
    return keys;
  }

  function clear() {
    try { localStorage.removeItem(LS); } catch { /* ignore */ }
  }

  // Wire a set of <input data-key="anthropic"> fields to the shared store.
  function bindInputs(root = document) {
    const inputs = [...root.querySelectorAll('input[data-key]')];
    const fill = () => {
      const keys = get();
      for (const el of inputs) el.value = keys[el.dataset.key] || '';
    };
    fill();
    for (const el of inputs) {
      el.addEventListener('change', () => set({ [el.dataset.key]: el.value }));
    }
    // Another tab or app changed the keys.
    window.addEventListener('storage', (e) => { if (e.key === LS) fill(); });
    return fill;
  }

  return { NAMES, get, set, clear, bindInputs };
})();
