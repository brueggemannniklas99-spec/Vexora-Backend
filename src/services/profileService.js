'use strict';

const db = require('../db/pool');
const { notFound, conflict } = require('../utils/errors');

async function getProfile(userId) {
  const { rows } = await db.query(
    `SELECT u.id, u.account_id, u.username, u.email, u.role, u.created_at,
            p.display_name, p.level, p.xp, p.loadout, p.stats,
            w.vbucks,
            (SELECT count(*)::int FROM player_inventories i WHERE i.user_id = u.id) AS owned_cosmetics
       FROM users u
       JOIN player_profiles p ON p.user_id = u.id
       JOIN wallets w ON w.user_id = u.id
      WHERE u.id = $1`,
    [userId]
  );
  const r = rows[0];
  if (!r) throw notFound('Profile not found');

  return {
    id: r.id,
    accountId: r.account_id,
    username: r.username,
    email: r.email,
    role: r.role,
    createdAt: r.created_at,
    profile: {
      displayName: r.display_name,
      level: r.level,
      xp: r.xp,
      loadout: r.loadout,
      stats: r.stats,
    },
    wallet: { vbucks: r.vbucks },
    ownedCosmetics: r.owned_cosmetics,
  };
}

async function updateDisplayName(userId, displayName) {
  try {
    const { rowCount } = await db.query('UPDATE player_profiles SET display_name = $2 WHERE user_id = $1', [
      userId,
      displayName,
    ]);
    if (rowCount === 0) throw notFound('Profile not found');
  } catch (err) {
    if (err.code === '23505') throw conflict('That display name is already taken');
    throw err;
  }
  return getProfile(userId);
}

module.exports = { getProfile, updateDisplayName };
