'use strict';

const db = require('../db/pool');
const { notFound, conflict, badRequest } = require('../utils/errors');

async function listInventory(userId, { type } = {}) {
  const params = [userId];
  let typeFilter = '';
  if (type) {
    params.push(type);
    typeFilter = ` AND c.type = $${params.length}`;
  }
  const { rows } = await db.query(
    `SELECT c.id, c.type, c.name, c.description, c.rarity, c.series, c.image_url, c.metadata,
            i.source, i.favorite, i.seen, i.acquired_at
       FROM player_inventories i JOIN cosmetics c ON c.id = i.cosmetic_id
      WHERE i.user_id = $1${typeFilter}
      ORDER BY c.type, c.name`,
    params
  );
  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    name: r.name,
    description: r.description,
    rarity: r.rarity,
    series: r.series,
    image: r.image_url,
    metadata: r.metadata,
    source: r.source,
    favorite: r.favorite,
    seen: r.seen,
    acquiredAt: r.acquired_at,
  }));
}

// Admin: give a cosmetic to a player for free.
async function grantCosmetic(userId, cosmeticId) {
  const cosmetic = await db.query('SELECT id, name FROM cosmetics WHERE id = $1 AND active = TRUE', [cosmeticId]);
  if (!cosmetic.rows[0]) throw badRequest(`Unknown or inactive cosmetic "${cosmeticId}"`);

  const user = await db.query('SELECT id FROM users WHERE id = $1', [userId]);
  if (!user.rows[0]) throw notFound('Player not found');

  const result = await db.query(
    `INSERT INTO player_inventories (user_id, cosmetic_id, source) VALUES ($1, $2, 'admin_grant')
     ON CONFLICT DO NOTHING`,
    [userId, cosmeticId]
  );
  if (result.rowCount === 0) throw conflict('Player already owns this cosmetic');
  return { cosmeticId, name: cosmetic.rows[0].name, granted: true };
}

async function updateInventoryItem(userId, cosmeticId, patch) {
  const sets = [];
  const params = [userId, cosmeticId];
  if (patch.favorite !== undefined) {
    params.push(patch.favorite);
    sets.push(`favorite = $${params.length}`);
  }
  if (patch.seen !== undefined) {
    params.push(patch.seen);
    sets.push(`seen = $${params.length}`);
  }
  if (sets.length === 0) throw badRequest('Provide favorite and/or seen');

  const { rows } = await db.query(
    `UPDATE player_inventories SET ${sets.join(', ')}
      WHERE user_id = $1 AND cosmetic_id = $2
      RETURNING cosmetic_id, favorite, seen`,
    params
  );
  if (!rows[0]) throw notFound('Inventory item not found');
  return { cosmeticId: rows[0].cosmetic_id, favorite: rows[0].favorite, seen: rows[0].seen };
}

module.exports = { listInventory, grantCosmetic, updateInventoryItem };
