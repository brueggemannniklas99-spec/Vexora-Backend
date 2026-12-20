'use strict';

const db = require('../db/pool');
const wallet = require('./walletService');
const { notFound, badRequest } = require('../utils/errors');

async function listPlayers({ search, limit = 50, offset = 0 }) {
  const params = [];
  let where = '';
  if (search) {
    params.push(search);
    where = `WHERE u.username ILIKE '%' || $1 || '%' OR u.email ILIKE '%' || $1 || '%' OR p.display_name ILIKE '%' || $1 || '%'`;
  }
  params.push(limit, offset);

  const { rows } = await db.query(
    `SELECT u.id, u.account_id, u.username, u.email, u.role, u.banned, u.created_at, u.last_login_at,
            p.display_name, w.vbucks, count(*) OVER() AS total
       FROM users u
       JOIN player_profiles p ON p.user_id = u.id
       JOIN wallets w ON w.user_id = u.id
       ${where}
      ORDER BY u.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return {
    total: rows[0] ? parseInt(rows[0].total, 10) : 0,
    players: rows.map((r) => ({
      id: r.id,
      accountId: r.account_id,
      username: r.username,
      displayName: r.display_name,
      email: r.email,
      role: r.role,
      banned: r.banned,
      vbucks: r.vbucks,
      createdAt: r.created_at,
      lastLoginAt: r.last_login_at,
    })),
  };
}

async function getPlayer(userId) {
  const { rows } = await db.query(
    `SELECT u.id, u.account_id, u.username, u.email, u.role, u.banned, u.ban_reason, u.created_at, u.last_login_at,
            p.display_name, p.level, p.xp, w.vbucks,
            (SELECT count(*)::int FROM player_inventories i WHERE i.user_id = u.id) AS owned_cosmetics
       FROM users u
       JOIN player_profiles p ON p.user_id = u.id
       JOIN wallets w ON w.user_id = u.id
      WHERE u.id = $1`,
    [userId]
  );
  const r = rows[0];
  if (!r) throw notFound('Player not found');

  const tx = await db.query(
    `SELECT amount, balance_after, reason, reference_type, reference_id, created_by, created_at
       FROM wallet_transactions WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 20`,
    [userId]
  );
  const purchases = await db.query(
    'SELECT id, offer_ref, price_paid, created_at FROM purchases WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10',
    [userId]
  );

  return {
    id: r.id,
    accountId: r.account_id,
    username: r.username,
    displayName: r.display_name,
    email: r.email,
    role: r.role,
    banned: r.banned,
    banReason: r.ban_reason,
    level: r.level,
    xp: r.xp,
    vbucks: r.vbucks,
    ownedCosmetics: r.owned_cosmetics,
    createdAt: r.created_at,
    lastLoginAt: r.last_login_at,
    recentTransactions: tx.rows.map((t) => ({
      amount: t.amount,
      balanceAfter: t.balance_after,
      reason: t.reason,
      referenceType: t.reference_type,
      referenceId: t.reference_id,
      createdBy: t.created_by,
      createdAt: t.created_at,
    })),
    recentPurchases: purchases.rows.map((p) => ({
      purchaseId: p.id,
      offerId: p.offer_ref,
      pricePaid: p.price_paid,
      purchasedAt: p.created_at,
    })),
  };
}

// Ban/unban and role changes. Any change to ban state or role logs the player out everywhere.
async function updatePlayer(userId, patch, actingAdminId) {
  if (userId === actingAdminId && (patch.banned === true || (patch.role && patch.role !== 'admin'))) {
    throw badRequest('You cannot ban or demote your own account');
  }

  const sets = [];
  const params = [userId];
  const add = (column, value) => {
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  };

  if (patch.banned !== undefined) {
    add('banned', patch.banned);
    add('ban_reason', patch.banned ? patch.banReason || null : null);
  }
  if (patch.role !== undefined) add('role', patch.role);
  if (sets.length === 0) throw badRequest('Nothing to update');
  sets.push('token_version = token_version + 1');

  const { rowCount } = await db.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1`, params);
  if (rowCount === 0) throw notFound('Player not found');
  return getPlayer(userId);
}

async function adjustVbucks(userId, amount, reason, adminId) {
  const balance = await db.withTransaction(async (client) => {
    const exists = await client.query('SELECT 1 FROM users WHERE id = $1', [userId]);
    if (!exists.rows[0]) throw notFound('Player not found');
    return wallet.applyDelta(client, userId, amount, {
      reason: amount >= 0 ? 'admin_grant' : 'admin_remove',
      referenceType: 'admin_note',
      referenceId: reason || null,
      createdBy: adminId,
    });
  });
  return { userId, change: amount, balance };
}

async function getStats() {
  const one = async (sql) => (await db.query(sql)).rows[0];
  const many = async (sql) => (await db.query(sql)).rows;

  const users = await one(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE banned)::int AS banned,
            count(*) FILTER (WHERE role = 'admin')::int AS admins,
            count(*) FILTER (WHERE last_login_at > now() - interval '24 hours')::int AS active_24h
       FROM users`
  );
  const economy = await one(
    `SELECT COALESCE((SELECT sum(vbucks) FROM wallets), 0)::bigint AS vbucks_in_circulation,
            (SELECT count(*)::int FROM purchases) AS purchases,
            COALESCE((SELECT sum(price_paid) FROM purchases), 0)::bigint AS vbucks_spent,
            (SELECT count(*)::int FROM player_inventories) AS owned_cosmetics`
  );
  const shop = await one(
    `SELECT count(*)::int AS live_offers FROM shop_offers
      WHERE active AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())`
  );
  const servers = await many('SELECT status, count(*)::int AS count FROM game_servers GROUP BY status');
  const sessions = await many('SELECT status, count(*)::int AS count FROM game_sessions GROUP BY status');
  const queue = await one("SELECT count(*)::int AS queued FROM matchmaking_queue WHERE status = 'queued'");

  const toMap = (list) => Object.fromEntries(list.map((r) => [r.status, r.count]));
  return {
    users: {
      total: users.total,
      banned: users.banned,
      admins: users.admins,
      activeLast24h: users.active_24h,
    },
    economy: {
      vbucksInCirculation: economy.vbucks_in_circulation,
      purchases: economy.purchases,
      vbucksSpent: economy.vbucks_spent,
      ownedCosmetics: economy.owned_cosmetics,
    },
    shop: { liveOffers: shop.live_offers },
    servers: toMap(servers),
    sessions: toMap(sessions),
    matchmaking: { queued: queue.queued },
  };
}

module.exports = { listPlayers, getPlayer, updatePlayer, adjustVbucks, getStats };
