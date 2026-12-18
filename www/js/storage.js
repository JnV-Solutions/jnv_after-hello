/*
 * After Hello — on-device storage.
 *
 * Preferences and drafts live in localStorage. The API key (FOSS only) goes
 * through the separate secret slot so it can be moved to Android Keystore-backed
 * storage when the app is wrapped with Capacitor, without touching the UI code.
 */
(function (root) {
  'use strict';
  const NFW = (root.NFW = root.NFW || {});
  const STATE_KEY = 'nfw:v2';
  const SECRET_KEY = 'nfw:v2:secret';
  const INSTALL_KEY = 'nfw:v2:install-id';
  const LEGACY = ['nfw_profile', 'nfw_your_name', 'nfw_model', 'nfw_api_key'];

  function read(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
  }
  function write(key, value) {
    try { localStorage.setItem(key, value); return true; } catch (_) { return false; }
  }
  function remove(key) {
    try { localStorage.removeItem(key); } catch (_) { /* storage unavailable */ }
  }
  function parse(raw, fallback) {
    try { return raw ? JSON.parse(raw) : fallback; } catch (_) { return fallback; }
  }

  function defaults() {
    return {
      profile: { name: '', points: ['', '', ''] },
      draft: { firstName: '', lastName: '', event: '', topics: ['', '', ''], format: 'linkedin', tone: 'friendly' },
      provider: { type: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-haiku-5-5' },
    };
  }

  const strings = (arr, min) => {
    const out = (Array.isArray(arr) ? arr : []).filter((s) => typeof s === 'string').slice(0, 5);
    while (out.length < min) out.push('');
    return out;
  };

  /** Merge stored state over defaults, dropping anything malformed. */
  function sanitize(stored) {
    const d = defaults();
    const s = stored && typeof stored === 'object' ? stored : {};
    const p = s.profile || {};
    const dr = s.draft || {};
    const pr = s.provider || {};
    const str = (v, fb) => (typeof v === 'string' ? v : fb);
    return {
      profile: { name: str(p.name, d.profile.name), points: strings(p.points, 1) },
      draft: {
        firstName: str(dr.firstName, ''),
        lastName: str(dr.lastName, ''),
        event: str(dr.event, ''),
        topics: strings(dr.topics, 1),
        format: str(dr.format, d.draft.format),
        tone: str(dr.tone, d.draft.tone),
      },
      provider: { type: str(pr.type, d.provider.type), baseUrl: str(pr.baseUrl, d.provider.baseUrl), model: str(pr.model, d.provider.model) },
    };
  }

  /** One-time import of v1.x keys. Old model IDs are retired, so they are dropped. */
  function migrateLegacy(state, flavor) {
    const name = read('nfw_your_name');
    const points = parse(read('nfw_profile'), null);
    if (name && !state.profile.name) state.profile.name = name;
    if (Array.isArray(points) && points.some(Boolean) && !state.profile.points.some(Boolean)) {
      state.profile.points = strings(points, 1);
    }
    const oldKey = read('nfw_api_key');
    if (oldKey && flavor === 'foss' && !read(SECRET_KEY)) write(SECRET_KEY, oldKey);
    LEGACY.forEach(remove); // never leave the old plaintext key behind
    return state;
  }

  function load(flavor) {
    let state = sanitize(parse(read(STATE_KEY), null));
    if (LEGACY.some((k) => read(k) !== null)) {
      state = migrateLegacy(state, flavor);
      write(STATE_KEY, JSON.stringify(state));
    }
    return state;
  }

  function save(state) {
    return write(STATE_KEY, JSON.stringify(state));
  }

  function installId() {
    let id = read(INSTALL_KEY);
    if (id) return id;
    if (root.crypto && typeof root.crypto.randomUUID === 'function') {
      id = root.crypto.randomUUID();
    } else {
      const b = new Uint8Array(16);
      root.crypto.getRandomValues(b);
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      id = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
    }
    write(INSTALL_KEY, id);
    return id;
  }

  NFW.storage = Object.freeze({
    defaults,
    load,
    save,
    installId,
    secret: Object.freeze({
      get: () => read(SECRET_KEY) || '',
      set: (v) => (v ? write(SECRET_KEY, v) : (remove(SECRET_KEY), true)),
    }),
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
