'use strict';
/*
 * AdMob rewarded-ad server-side verification (SSV).
 *
 * When a user finishes a rewarded ad, Google calls our callback URL with
 * query parameters and an ECDSA signature. We verify the signature against
 * Google's published keys, so a modified app cannot fake a reward.
 * https://developers.google.com/admob/android/ssv
 *
 * Signed content = the raw query string up to (not including) "&signature=".
 * signature: web-safe base64 DER ECDSA (P-256, SHA-256). key_id picks the key.
 */
const crypto = require('node:crypto');

const KEY_TTL_MS = 24 * 3600 * 1000;
const REFETCH_GAP_MS = 60 * 1000;

function createVerifier({ keysUrl, fetchImpl = fetch, now = () => Date.now() }) {
  let keys = new Map();
  let fetchedAt = 0;
  let lastAttempt = 0;

  async function loadKeys(force) {
    const t = now();
    if (!force && keys.size && t - fetchedAt < KEY_TTL_MS) return;
    if (t - lastAttempt < REFETCH_GAP_MS && keys.size) return;
    lastAttempt = t;
    const res = await fetchImpl(keysUrl, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`AdMob keys fetch failed: ${res.status}`);
    const body = await res.json();
    const next = new Map();
    for (const k of body.keys || []) {
      if (k && k.keyId != null && k.pem) next.set(String(k.keyId), crypto.createPublicKey(k.pem));
    }
    if (!next.size) throw new Error('AdMob keys response had no keys');
    keys = next;
    fetchedAt = t;
  }

  /**
   * Verify a callback. `rawQuery` is the URL's query string without "?".
   * Returns { ok: true, params } or { ok: false, reason }.
   */
  async function verify(rawQuery) {
    const idx = rawQuery.indexOf('&signature=');
    if (idx < 0) return { ok: false, reason: 'missing signature' };
    const message = Buffer.from(rawQuery.slice(0, idx), 'utf8');
    const params = new URLSearchParams(rawQuery);
    const sigB64 = params.get('signature');
    const keyId = params.get('key_id');
    if (!sigB64 || !keyId) return { ok: false, reason: 'missing signature or key_id' };

    try {
      await loadKeys(false);
      if (!keys.has(keyId)) await loadKeys(true); // Google rotated keys
    } catch (err) {
      return { ok: false, reason: 'keys unavailable', retryable: true, detail: err.message };
    }
    const key = keys.get(keyId);
    if (!key) return { ok: false, reason: 'unknown key_id' };

    const signature = Buffer.from(sigB64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    let valid = false;
    try {
      valid = crypto.verify('sha256', message, key, signature);
    } catch (_) {
      valid = false;
    }
    if (!valid) return { ok: false, reason: 'bad signature' };
    return { ok: true, params: Object.fromEntries(params) };
  }

  return { verify };
}

module.exports = { createVerifier };
