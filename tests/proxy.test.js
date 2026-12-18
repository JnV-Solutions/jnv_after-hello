// Run: node --test tests/proxy.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { createApp } = require('../proxy/server.js');
const { createVerifier } = require('../proxy/lib/ssv.js');

const ID = 'b5c7d9e1-2f3a-4b5c-8d6e-7f8091a2b3c4';
const AD_UNIT = '9876543210';
const BODY = {
  format: 'linkedin', tone: 'friendly',
  sender: { name: 'Sam', points: ['Cloud architect'] },
  recipient: { firstName: 'Dana', lastName: 'Lee' },
  event: 'Austin DevOps Days', topics: ['SECRET-TOPIC kubernetes costs'],
};

// Google-style signing key, served from a local "gstatic"
const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const KEY_ID = '3335741209';
function signedQuery(fields) {
  const msg = new URLSearchParams(fields).toString();
  const sig = crypto.sign('sha256', Buffer.from(msg), privateKey).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${msg}&signature=${sig}&key_id=${KEY_ID}`;
}
function rewardFields(tx, userId = ID, adUnit = AD_UNIT) {
  return { ad_network: '5450213213286189855', ad_unit: adUnit, reward_amount: '25', reward_item: 'messages', timestamp: String(Date.now()), transaction_id: tx, user_id: userId };
}
const keysFetch = async () => ({ ok: true, json: async () => ({ keys: [{ keyId: Number(KEY_ID), pem: publicKey.export({ type: 'spki', format: 'pem' }) }] }) });

async function start(opts = {}) {
  const logs = [];
  const calls = [];
  const cfg = {
    host: '127.0.0.1', port: 0, dbPath: ':memory:', apiKey: 'sk-test', anthropicBase: 'http://unused', model: 'claude-haiku-5-5',
    free: 25, reward: 25, maxRewards: opts.maxRewards ?? 20, dailyCap: opts.dailyCap ?? 3000,
    perIpPerMin: opts.perIpPerMin ?? 1000, perInstallPerMin: opts.perInstallPerMin ?? 1000,
    admobAdUnit: AD_UNIT, admobKeysUrl: 'http://keys', corsOrigins: ['https://localhost'], trustCloudflare: true, connectCharLimit: 200,
  };
  const complete = opts.complete || (async (req) => { calls.push(req); return 'Hi Dana, great meeting you at Austin DevOps Days.'; });
  const server = createApp(cfg, { complete, log: (e) => logs.push(e), verifier: createVerifier({ keysUrl: 'http://keys', fetchImpl: keysFetch }) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (path, init = {}) => fetch(base + path, init).then(async (r) => ({ status: r.status, headers: r.headers, body: await r.json().catch(() => null) }));
  const gen = (id = ID, body = BODY) => req('/networking/v1/generate', { method: 'POST', headers: { 'content-type': 'application/json', 'x-install-id': id }, body: JSON.stringify(body) });
  const quota = (id = ID) => req('/networking/v1/quota', { headers: { 'x-install-id': id } });
  const ssv = (q) => req('/networking/v1/admob/ssv?' + q);
  return { server, logs, calls, req, gen, quota, ssv, close: () => new Promise((r) => server.close(r)) };
}

test('fresh install gets 25 free messages', async (t) => {
  const s = await start(); t.after(s.close);
  const r = await s.quota();
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.quota.used, r.body.quota.limit, r.body.quota.remaining, r.body.quota.rewardSize], [0, 25, 25, 25]);
  assert.equal(r.body.quota.canEarnReward, true);
  assert.match(r.body.quota.resetsAt, /^\d{4}-\d{2}-01T00:00:00/);
});

test('generate returns the message and counts it', async (t) => {
  const s = await start(); t.after(s.close);
  const r = await s.gen();
  assert.equal(r.status, 200);
  assert.match(r.body.text, /^Hi Dana/);
  assert.equal(r.body.quota.used, 1);
  assert.match(s.calls[0].system, /Format rules/);
  assert.match(s.calls[0].messages[0].content, /<details>/);
});

test('logs never contain what the user typed or the message', async (t) => {
  const s = await start(); t.after(s.close);
  await s.gen();
  const all = JSON.stringify(s.logs);
  assert.ok(!all.includes('SECRET-TOPIC') && !all.includes('Hi Dana') && !all.includes('Austin'));
  assert.equal(s.logs.at(-1).status, 200);
});

test('26th message is refused without calling the model', async (t) => {
  const s = await start(); t.after(s.close);
  for (let i = 0; i < 25; i++) assert.equal((await s.gen()).status, 200);
  const r = await s.gen();
  assert.equal(r.status, 429);
  assert.equal(r.body.error, 'quota_exceeded');
  assert.equal(r.body.quota.remaining, 0);
  assert.equal(s.calls.length, 25);
});

test('a failed model call does not use up a message', async (t) => {
  const s = await start({ complete: async () => { const e = new Error('x'); e.code = 'upstream_error'; throw e; } }); t.after(s.close);
  const r = await s.gen();
  assert.equal(r.status, 502);
  assert.equal((await s.quota()).body.quota.used, 0);
});

test('verified rewarded ad adds 25 messages, once per transaction', async (t) => {
  const s = await start(); t.after(s.close);
  const q = signedQuery(rewardFields('tx-1'));
  const r1 = await s.ssv(q);
  assert.deepEqual([r1.status, r1.body.granted], [200, true]);
  const r2 = await s.ssv(q); // Google retry / replay
  assert.deepEqual([r2.status, r2.body.granted], [200, false]);
  const quota = (await s.quota()).body.quota;
  assert.deepEqual([quota.limit, quota.rewards], [50, 1]);
});

test('reward lets a user who ran out keep going', async (t) => {
  const s = await start(); t.after(s.close);
  for (let i = 0; i < 25; i++) await s.gen();
  assert.equal((await s.gen()).status, 429);
  await s.ssv(signedQuery(rewardFields('tx-2')));
  assert.equal((await s.gen()).status, 200);
});

test('tampered or unsigned callbacks are rejected', async (t) => {
  const s = await start(); t.after(s.close);
  const good = signedQuery(rewardFields('tx-3'));
  const tampered = good.replace('reward_amount=25', 'reward_amount=99');
  assert.equal((await s.ssv(tampered)).status, 403);
  assert.equal((await s.ssv(new URLSearchParams(rewardFields('tx-4')).toString())).status, 403);
  assert.equal((await s.quota()).body.quota.rewards, 0);
});

test('valid signature for another ad unit is acknowledged but not granted', async (t) => {
  const s = await start(); t.after(s.close);
  const r = await s.ssv(signedQuery(rewardFields('tx-5', ID, '1111111111')));
  assert.deepEqual([r.status, r.body.granted], [200, false]);
  // AdMob console "Verify URL" test: no user id
  const r2 = await s.ssv(signedQuery(rewardFields('tx-6', '')));
  assert.deepEqual([r2.status, r2.body.granted], [200, false]);
});

test('reward cap per month is enforced', async (t) => {
  const s = await start({ maxRewards: 2 }); t.after(s.close);
  for (const tx of ['a', 'b', 'c']) await s.ssv(signedQuery(rewardFields('cap-' + tx)));
  const q = (await s.quota()).body.quota;
  assert.deepEqual([q.rewards, q.limit, q.canEarnReward], [2, 75, false]);
});

test('bad install IDs, bad JSON, wrong type and oversize bodies are rejected', async (t) => {
  const s = await start(); t.after(s.close);
  assert.equal((await s.gen('not-a-uuid')).status, 400);
  assert.equal((await s.quota('')).status, 400);
  const bad = await s.req('/networking/v1/generate', { method: 'POST', headers: { 'content-type': 'application/json', 'x-install-id': ID }, body: '{nope' });
  assert.equal(bad.status, 400);
  const text = await s.req('/networking/v1/generate', { method: 'POST', headers: { 'content-type': 'text/plain', 'x-install-id': ID }, body: '{}' });
  assert.equal(text.status, 415);
  const big = await s.req('/networking/v1/generate', { method: 'POST', headers: { 'content-type': 'application/json', 'x-install-id': ID }, body: JSON.stringify({ x: 'a'.repeat(10000) }) }).catch(() => ({ status: 413 }));
  assert.equal(big.status, 413);
  const invalid = await s.gen(ID, { ...BODY, event: '' });
  assert.deepEqual([invalid.status, invalid.body.error], [400, 'invalid_input']);
  assert.equal((await s.quota()).body.quota.used, 0);
});

test('per-install rate limit', async (t) => {
  const s = await start({ perInstallPerMin: 3 }); t.after(s.close);
  for (let i = 0; i < 3; i++) assert.equal((await s.gen()).status, 200);
  const r = await s.gen();
  assert.deepEqual([r.status, r.body.error], [429, 'rate_limited']);
});

test('daily spend guard stops all generation', async (t) => {
  const s = await start({ dailyCap: 2 }); t.after(s.close);
  const other = 'c5c7d9e1-2f3a-4b5c-8d6e-7f8091a2b3c4';
  await s.gen(); await s.gen(other);
  const r = await s.gen();
  assert.deepEqual([r.status, r.body.error], [503, 'busy']);
});

test('CORS allows the app origin only', async (t) => {
  const s = await start(); t.after(s.close);
  const ok = await fetch(s.server.address && `http://127.0.0.1:${s.server.address().port}/networking/v1/generate`, { method: 'OPTIONS', headers: { origin: 'https://localhost' } });
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://localhost');
  const no = await fetch(`http://127.0.0.1:${s.server.address().port}/networking/v1/generate`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assert.equal(no.headers.get('access-control-allow-origin'), null);
});

test('real Anthropic client sends the right request', async (t) => {
  let seen;
  const upstream = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      seen = { headers: req.headers, body: JSON.parse(b), url: req.url };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text: 'Hello Dana' }] }));
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  t.after(() => upstream.close());
  const { anthropicComplete } = require('../proxy/server.js');
  const complete = anthropicComplete({ anthropicBase: `http://127.0.0.1:${upstream.address().port}`, apiKey: 'sk-test', model: 'claude-haiku-5-5' });
  const text = await complete({ system: 'sys', messages: [{ role: 'user', content: 'hi' }], maxTokens: 100 });
  assert.equal(text, 'Hello Dana');
  assert.equal(seen.url, '/v1/messages');
  assert.equal(seen.headers['x-api-key'], 'sk-test');
  assert.equal(seen.body.model, 'claude-haiku-5-5');
  assert.equal(seen.headers['anthropic-dangerous-direct-browser-access'], undefined);
});

test('allowance resets each month and old months are deleted', () => {
  const { openStore } = require('../proxy/lib/store.js');
  let clock = new Date('2026-12-20T12:00:00Z');
  const st = openStore(':memory:', { free: 25, reward: 25, maxRewards: 20 }, () => clock);
  for (let i = 0; i < 25; i++) st.reserve(ID);
  st.grantReward('dec-tx', ID);
  assert.deepEqual([st.quota(ID).used, st.quota(ID).limit], [25, 50]);
  assert.equal(st.quota(ID).resetsAt, '2027-01-01T00:00:00.000Z');

  clock = new Date('2027-01-02T00:00:00Z');
  assert.deepEqual([st.quota(ID).used, st.quota(ID).limit, st.quota(ID).rewards], [0, 25, 0]);

  st.close();
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nfw-')), 'u.db');
  clock = new Date('2026-12-20T12:00:00Z');
  const st2 = openStore(file, { free: 25, reward: 25, maxRewards: 20 }, () => clock);
  st2.reserve(ID); st2.grantReward('dec-tx', ID);
  clock = new Date('2027-02-15T00:00:00Z');
  st2.prune(); // December is now older than the previous month
  st2.close();
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM usage').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reward_tx').get().n, 0);
  db.close();
});
