'use strict';
/*
 * Follow-Up Writer proxy (Play version).
 *
 *   GET  /networking/v1/quota            remaining messages for an install
 *   POST /networking/v1/generate         write a message (structured fields only)
 *   GET  /networking/v1/admob/ssv        AdMob rewarded-ad callback (+25 messages)
 *   GET  /healthz                        liveness check
 *
 * The app never sends a prompt. The prompt is built here with the same
 * prompt.js the app ships, so this server can only write follow-up messages.
 * It never logs or stores what users typed or the messages it writes.
 *
 * No npm dependencies: Node 22.13+ (built-in fetch, node:sqlite).
 */
const http = require('node:http');
const path = require('node:path');
const P = require(path.join(__dirname, '..', 'www', 'js', 'prompt.js'));
const { openStore } = require('./lib/store');
const { createVerifier } = require('./lib/ssv');

const BASE = '/networking/v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BODY = 8 * 1024;

function loadConfig(env = process.env) {
  const int = (name, def) => {
    const v = env[name];
    if (v === undefined || v === '') return def;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number`);
    return n;
  };
  let apiKey = env.ANTHROPIC_API_KEY || '';
  if (!apiKey && env.ANTHROPIC_API_KEY_FILE) {
    apiKey = require('node:fs').readFileSync(env.ANTHROPIC_API_KEY_FILE, 'utf8').trim();
  }
  const cfg = {
    host: env.HOST || '127.0.0.1',
    port: int('PORT', 8787),
    dbPath: env.DB_PATH || path.join(__dirname, 'usage.db'),
    apiKey,
    anthropicBase: (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, ''),
    model: env.MODEL || 'claude-haiku-5-5',
    free: int('FREE_MESSAGES', 25),
    reward: int('REWARD_MESSAGES', 25),
    maxRewards: int('MAX_REWARDS_PER_MONTH', 20),
    dailyCap: int('DAILY_GENERATION_CAP', 3000),
    perIpPerMin: int('RATE_PER_IP_PER_MIN', 20),
    perInstallPerMin: int('RATE_PER_INSTALL_PER_MIN', 6),
    admobAdUnit: (env.ADMOB_REWARDED_AD_UNIT || '').split('/').pop(),
    admobKeysUrl: env.ADMOB_KEYS_URL || 'https://www.gstatic.com/admob/reward/verifier-keys.json',
    corsOrigins: (env.CORS_ORIGINS || 'https://localhost').split(',').map((s) => s.trim()).filter(Boolean),
    trustCloudflare: env.TRUST_CLOUDFLARE !== '0',
    connectCharLimit: int('CONNECT_CHAR_LIMIT', P.DEFAULT_CONNECT_LIMIT),
  };
  if (!cfg.apiKey) throw new Error('Set ANTHROPIC_API_KEY or ANTHROPIC_API_KEY_FILE');
  return cfg;
}

// ------------------------------------------------------------- rate limits

function createLimiter(perMinute) {
  const hits = new Map();
  return {
    allow(key, t = Date.now()) {
      if (!perMinute) return true;
      const windowStart = t - 60000;
      const list = (hits.get(key) || []).filter((x) => x > windowStart);
      if (list.length >= perMinute) { hits.set(key, list); return false; }
      list.push(t);
      hits.set(key, list);
      return true;
    },
    sweep(t = Date.now()) {
      for (const [k, list] of hits) if (!list.some((x) => x > t - 60000)) hits.delete(k);
    },
  };
}

// --------------------------------------------------------------- Anthropic

function anthropicComplete(cfg, fetchImpl = fetch) {
  return async function complete({ system, messages, maxTokens }) {
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetchImpl(cfg.anthropicBase + '/v1/messages', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': cfg.apiKey,
            'anthropic-version': '2023-06-01',
          },
          // Thinking off: newer Claude models think by default, and the thinking
          // would use up the small token budget before any message is written.
          body: JSON.stringify({ model: cfg.model, max_tokens: maxTokens || 600, thinking: { type: 'disabled' }, system, messages }),
          signal: AbortSignal.timeout(30000),
        });
      } catch (err) {
        const e = new Error('upstream unreachable');
        e.code = err && err.name === 'TimeoutError' ? 'upstream_timeout' : 'upstream_error';
        throw e;
      }
      if (res.ok) {
        const body = await res.json();
        return (body.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
      }
      const retryable = [429, 500, 502, 503, 504, 529].includes(res.status);
      if (retryable && attempt < 1) {
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      const e = new Error(`upstream ${res.status}`);
      e.code = 'upstream_error';
      e.status = res.status;
      throw e;
    }
  };
}

// ---------------------------------------------------------------- the app

function createApp(cfg, deps = {}) {
  const now = deps.now || (() => new Date());
  const log = deps.log || ((entry) => console.log(JSON.stringify(entry)));
  const store = deps.store || openStore(cfg.dbPath, { free: cfg.free, reward: cfg.reward, maxRewards: cfg.maxRewards }, now);
  const verifier = deps.verifier || createVerifier({ keysUrl: cfg.admobKeysUrl, fetchImpl: deps.fetchImpl });
  const complete = deps.complete || anthropicComplete(cfg, deps.fetchImpl);
  const ipLimiter = createLimiter(cfg.perIpPerMin);
  const installLimiter = createLimiter(cfg.perInstallPerMin);

  store.prune();
  const timers = [
    setInterval(() => store.prune(), 3600 * 1000),
    setInterval(() => { ipLimiter.sweep(); installLimiter.sweep(); }, 5 * 60 * 1000),
  ];
  timers.forEach((t) => t.unref());

  function clientIp(req) {
    if (cfg.trustCloudflare && req.headers['cf-connecting-ip']) return String(req.headers['cf-connecting-ip']);
    return req.socket.remoteAddress || 'unknown';
  }

  function corsHeaders(req) {
    const origin = req.headers.origin;
    if (!origin || !cfg.corsOrigins.includes(origin)) return {};
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': 'content-type, x-install-id, x-app-version',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-max-age': '600',
      vary: 'Origin',
    };
  }

  function send(req, res, status, body, extra) {
    const payload = JSON.stringify(body);
    res.writeHead(status, Object.assign({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'content-length': Buffer.byteLength(payload),
    }, corsHeaders(req), extra || {}));
    res.end(payload);
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { reject(Object.assign(new Error('too large'), { code: 'too_large' })); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  }

  function installIdFrom(req) {
    const id = String(req.headers['x-install-id'] || '');
    return UUID_RE.test(id) ? id.toLowerCase() : null;
  }

  async function handle(req, res, ctx) {
    const url = new URL(req.url, 'http://local');
    const route = url.pathname;
    ctx.route = route;

    if (req.method === 'OPTIONS' && route.startsWith(BASE)) {
      res.writeHead(204, corsHeaders(req));
      return res.end();
    }

    if (route === '/healthz' && req.method === 'GET') return send(req, res, 200, { ok: true });

    // --- AdMob reward callback (called by Google's servers, not the app)
    if (route === BASE + '/admob/ssv' && req.method === 'GET') {
      const raw = (req.url.split('?')[1] || '');
      const v = await verifier.verify(raw);
      if (!v.ok) {
        ctx.note = v.reason;
        return send(req, res, v.retryable ? 503 : 403, { ok: false });
      }
      const p = v.params;
      const userId = String(p.user_id || '').toLowerCase();
      // AdMob's "Verify URL" test and other apps' ad units: valid but not ours to grant.
      if (!cfg.admobAdUnit || p.ad_unit !== cfg.admobAdUnit || !UUID_RE.test(userId) || !p.transaction_id) {
        ctx.note = 'verified, not granted';
        return send(req, res, 200, { ok: true, granted: false });
      }
      const result = store.grantReward(String(p.transaction_id), userId);
      ctx.note = 'reward ' + result;
      ctx.install = userId.slice(0, 8);
      return send(req, res, 200, { ok: true, granted: result === 'granted' });
    }

    // --- App endpoints
    const ip = clientIp(req);
    if (!ipLimiter.allow(ip)) return send(req, res, 429, { error: 'rate_limited', message: 'Too many requests. Wait a minute and try again.' });

    if (route === BASE + '/quota' && req.method === 'GET') {
      const id = installIdFrom(req);
      if (!id) return send(req, res, 400, { error: 'bad_install_id' });
      ctx.install = id.slice(0, 8);
      return send(req, res, 200, { quota: store.quota(id) });
    }

    if (route === BASE + '/generate' && req.method === 'POST') {
      const id = installIdFrom(req);
      if (!id) return send(req, res, 400, { error: 'bad_install_id' });
      ctx.install = id.slice(0, 8);
      if (!installLimiter.allow(id)) return send(req, res, 429, { error: 'rate_limited', message: 'Slow down a little and try again in a minute.' });
      if (!String(req.headers['content-type'] || '').startsWith('application/json')) return send(req, res, 415, { error: 'json_required' });

      let input;
      try {
        input = JSON.parse(await readBody(req));
      } catch (err) {
        if (err.code === 'too_large') return send(req, res, 413, { error: 'too_large' });
        return send(req, res, 400, { error: 'invalid_input', message: 'Request was not valid JSON.' });
      }
      const v = P.validate(input);
      if (!v.ok) return send(req, res, 400, { error: 'invalid_input', message: v.errors[0].message });

      if (cfg.dailyCap && store.dailyCount() >= cfg.dailyCap) {
        ctx.note = 'daily cap';
        return send(req, res, 503, { error: 'busy', message: 'The service is busy right now. Please try again later.' }, { 'retry-after': '3600' });
      }
      if (!store.reserve(id)) return send(req, res, 429, { error: 'quota_exceeded', quota: store.quota(id) });

      let out;
      try {
        out = await P.generate(v.data, complete, { charLimit: cfg.connectCharLimit });
      } catch (err) {
        store.refund(id);
        ctx.note = err.code || 'generate_error';
        if (err.code === 'invalid_input') return send(req, res, 400, { error: 'invalid_input', message: err.message });
        if (err.code === 'upstream_timeout') return send(req, res, 504, { error: 'upstream_timeout' });
        return send(req, res, 502, { error: 'upstream_error' });
      }
      store.countSuccess();
      return send(req, res, 200, {
        text: out.text, subject: out.subject, body: out.body, truncated: out.truncated, quota: store.quota(id),
      });
    }

    return send(req, res, 404, { error: 'not_found' });
  }

  const server = http.createServer((req, res) => {
    const started = Date.now();
    const ctx = {};
    res.on('finish', () => {
      // One line per request. Never includes request bodies or generated text.
      log({ t: new Date().toISOString(), ip: clientIp(req), m: req.method, route: ctx.route, status: res.statusCode, ms: Date.now() - started, install: ctx.install, note: ctx.note });
    });
    handle(req, res, ctx).catch((err) => {
      ctx.note = 'internal: ' + (err && err.message);
      if (!res.headersSent) send(req, res, 500, { error: 'internal' });
      else res.destroy();
    });
  });
  server.requestTimeout = 45000;
  server.headersTimeout = 15000;
  server.on('close', () => { timers.forEach(clearInterval); store.close(); });
  return server;
}

if (require.main === module) {
  const cfg = loadConfig();
  const server = createApp(cfg);
  server.listen(cfg.port, cfg.host, () => {
    console.log(JSON.stringify({ t: new Date().toISOString(), msg: `listening on ${cfg.host}:${cfg.port}`, model: cfg.model, free: cfg.free, reward: cfg.reward }));
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

module.exports = { createApp, loadConfig, createLimiter, anthropicComplete };
