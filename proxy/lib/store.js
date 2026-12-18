'use strict';
/*
 * Usage store: monthly message counts, earned rewards, and a daily total.
 * Uses Node's built-in SQLite (no npm packages). Node runs this on one
 * thread, so each statement below is atomic with respect to other requests.
 *
 * Retention (matches the app's privacy policy):
 *   usage + rewards: current and previous month only
 *   daily totals: 14 days
 * Nothing here stores what users typed or the messages written for them.
 */
const { DatabaseSync } = require('node:sqlite');

function monthKey(d) {
  return d.toISOString().slice(0, 7); // YYYY-MM (UTC)
}
function prevMonthKey(d) {
  return monthKey(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)));
}
function nextMonthStart(d) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
}

function openStore(dbPath, limits, now = () => new Date()) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS usage (
      install_id TEXT NOT NULL,
      month      TEXT NOT NULL,
      used       INTEGER NOT NULL DEFAULT 0,
      rewards    INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (install_id, month)
    );
    CREATE TABLE IF NOT EXISTS reward_tx (
      transaction_id TEXT PRIMARY KEY,
      install_id     TEXT NOT NULL,
      month          TEXT NOT NULL,
      granted        INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS daily (
      day   TEXT PRIMARY KEY,
      count INTEGER NOT NULL DEFAULT 0
    );
  `);

  const { free, reward, maxRewards } = limits;
  const q = {
    ensure: db.prepare('INSERT OR IGNORE INTO usage (install_id, month) VALUES (?, ?)'),
    get: db.prepare('SELECT used, rewards FROM usage WHERE install_id = ? AND month = ?'),
    reserve: db.prepare('UPDATE usage SET used = used + 1 WHERE install_id = ? AND month = ? AND used < ? + ? * rewards'),
    refund: db.prepare('UPDATE usage SET used = used - 1 WHERE install_id = ? AND month = ? AND used > 0'),
    addReward: db.prepare('UPDATE usage SET rewards = rewards + 1 WHERE install_id = ? AND month = ? AND rewards < ?'),
    txInsert: db.prepare('INSERT OR IGNORE INTO reward_tx (transaction_id, install_id, month, granted) VALUES (?, ?, ?, 0)'),
    txGranted: db.prepare('UPDATE reward_tx SET granted = 1 WHERE transaction_id = ?'),
    dayGet: db.prepare('SELECT count FROM daily WHERE day = ?'),
    dayInc: db.prepare('INSERT INTO daily (day, count) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET count = count + 1'),
    pruneUsage: db.prepare('DELETE FROM usage WHERE month < ?'),
    pruneTx: db.prepare('DELETE FROM reward_tx WHERE month < ?'),
    pruneDaily: db.prepare('DELETE FROM daily WHERE day < ?'),
  };

  function row(installId) {
    const m = monthKey(now());
    q.ensure.run(installId, m);
    return { m, r: q.get.get(installId, m) };
  }

  function quota(installId) {
    const d = now();
    const { r } = row(installId);
    const limit = free + reward * r.rewards;
    return {
      used: r.used,
      limit,
      remaining: Math.max(0, limit - r.used),
      free,
      rewardSize: reward,
      rewards: r.rewards,
      maxRewards,
      canEarnReward: r.rewards < maxRewards,
      resetsAt: nextMonthStart(d).toISOString(),
    };
  }

  return {
    quota,

    /** Take one message from the allowance. False when it's used up. */
    reserve(installId) {
      const { m } = row(installId);
      return q.reserve.run(installId, m, free, reward).changes === 1;
    },

    /** Give a reserved message back (the model call failed). */
    refund(installId) {
      q.refund.run(installId, monthKey(now()));
    },

    /**
     * Record a verified rewarded-ad view. Each AdMob transaction counts once.
     * Returns 'granted', 'duplicate' or 'cap'.
     */
    grantReward(transactionId, installId) {
      const { m } = row(installId);
      if (q.txInsert.run(transactionId, installId, m).changes === 0) return 'duplicate';
      if (q.addReward.run(installId, m, maxRewards).changes === 0) return 'cap';
      q.txGranted.run(transactionId);
      return 'granted';
    },

    dailyCount() {
      const r = q.dayGet.get(now().toISOString().slice(0, 10));
      return r ? r.count : 0;
    },
    countSuccess() {
      q.dayInc.run(now().toISOString().slice(0, 10));
    },

    /** Delete anything older than the retention windows. */
    prune() {
      const d = now();
      const keep = prevMonthKey(d);
      q.pruneUsage.run(keep);
      q.pruneTx.run(keep);
      q.pruneDaily.run(new Date(d.getTime() - 14 * 86400000).toISOString().slice(0, 10));
    },

    close() { db.close(); },
  };
}

module.exports = { openStore, monthKey, prevMonthKey, nextMonthStart };
