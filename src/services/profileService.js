'use strict';

const db = require('../db/pool');
const { notFound, conflict, badRequest } = require('../utils/errors');
const { LOADOUT_SLOTS, updateLoadout } = require('../utils/loadout');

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

// Persist the launcher's stable loadout keys while only allowing owned cosmetics
// of the matching type to be equipped.
async function setLoadoutItem(userId, slot, cosmeticId, index = 0) {
  const type = LOADOUT_SLOTS[slot];
  if (!type) throw badRequest('Unknown loadout slot');
  if (slot === 'emote' && (!Number.isInteger(index) || index < 0 || index > 5)) {
    throw badRequest('Emote index must be between 0 and 5');
  }

  return db.withTransaction(async (client) => {
    const profile = await client.query('SELECT loadout FROM player_profiles WHERE user_id = $1 FOR UPDATE', [userId]);
    if (!profile.rows[0]) throw notFound('Profile not found');
    const loadout = updateLoadout(profile.rows[0].loadout, slot, cosmeticId, index);
    if (cosmeticId !== null) {
      const { rows } = await client.query(
        `SELECT c.id FROM cosmetics c
          JOIN player_inventories i ON i.cosmetic_id = c.id AND i.user_id = $1
         WHERE c.id = $2 AND c.type = $3 AND c.active = TRUE`,
        [userId, cosmeticId, type]
      );
      if (!rows[0]) throw badRequest('Cosmetic is not owned, active, or valid for this loadout slot');
    }

    await client.query('UPDATE player_profiles SET loadout = $2::jsonb WHERE user_id = $1', [userId, JSON.stringify(loadout)]);
    return loadout;
  });
}

module.exports = { getProfile, updateDisplayName, setLoadoutItem, LOADOUT_SLOTS };
