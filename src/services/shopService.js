'use strict';

const db = require('../db/pool');
const logger = require('../utils/logger');
const { loadAll } = require('./dataFiles');
const wallet = require('./walletService');
const { seededShuffle } = require('../utils/seededRandom');
const { badRequest, notFound, conflict } = require('../utils/errors');

const ROTATION_LOCK_ID = 727274002;
const SECTIONS = ['daily', 'featured'];

// ---------------------------------------------------------------
// Reading the shop
// ---------------------------------------------------------------

const OFFER_SELECT = `
  SELECT o.id, o.offer_id, o.section, o.name, o.price, o.sort_order, o.source, o.active, o.starts_at, o.ends_at,
         (SELECT count(*)::int FROM shop_offer_items x WHERE x.offer_id = o.id) AS total_items,
         COALESCE(json_agg(json_build_object(
           'id', c.id, 'type', c.type, 'name', c.name, 'description', c.description,
           'rarity', c.rarity, 'series', c.series, 'image', c.image_url, 'metadata', c.metadata
         ) ORDER BY c.name) FILTER (WHERE c.id IS NOT NULL AND c.active), '[]'::json) AS items
    FROM shop_offers o
    LEFT JOIN shop_offer_items oi ON oi.offer_id = o.id
    LEFT JOIN cosmetics c ON c.id = oi.cosmetic_id
`;

function mapOffer(row, ownedSet) {
  const items = row.items;
  const ownedCount = ownedSet ? items.filter((i) => ownedSet.has(i.id)).length : 0;
  return {
    offerId: row.offer_id,
    section: row.section,
    name: row.name || (items[0] ? items[0].name : row.offer_id),
    price: row.price,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    items,
    owned: ownedSet ? items.length > 0 && ownedCount === items.length : undefined,
    partiallyOwned: ownedSet ? ownedCount > 0 && ownedCount < items.length : undefined,
  };
}

async function getOwnedSet(userId) {
  const { rows } = await db.query('SELECT cosmetic_id FROM player_inventories WHERE user_id = $1', [userId]);
  return new Set(rows.map((r) => r.cosmetic_id));
}

// The shop as the player sees it right now. userId is optional; with it, offers are marked as owned.
async function getShop(userId) {
  const { rows } = await db.query(
    `${OFFER_SELECT}
      WHERE o.active = TRUE AND o.starts_at <= now() AND (o.ends_at IS NULL OR o.ends_at > now())
      GROUP BY o.id
      ORDER BY o.section, o.sort_order, o.offer_id`
  );

  const ownedSet = userId ? await getOwnedSet(userId) : null;
  // Hide offers where one of the cosmetics was deactivated, so nobody buys half a bundle.
  const offers = rows.filter((r) => r.items.length === r.total_items && r.total_items > 0).map((r) => mapOffer(r, ownedSet));

  const sections = {};
  for (const section of SECTIONS) {
    const list = offers.filter((o) => o.section === section);
    const ends = list.map((o) => o.endsAt).filter(Boolean).sort((a, b) => a - b);
    sections[section] = { endsAt: ends[0] || null, offers: list };
  }
  return { generatedAt: new Date().toISOString(), sections };
}

// ---------------------------------------------------------------
// Purchasing
// ---------------------------------------------------------------

async function purchase(userId, offerId) {
  return db.withTransaction(async (client) => {
    const offerRes = await client.query(
      `SELECT id, offer_id, price FROM shop_offers
        WHERE offer_id = $1 AND active = TRUE AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())
        FOR SHARE`,
      [offerId]
    );
    const offer = offerRes.rows[0];
    if (!offer) throw notFound('This offer is not available');

    const itemsRes = await client.query(
      `SELECT c.id, c.name, c.active
         FROM shop_offer_items oi JOIN cosmetics c ON c.id = oi.cosmetic_id
        WHERE oi.offer_id = $1`,
      [offer.id]
    );
    const items = itemsRes.rows;
    if (items.length === 0 || items.some((i) => !i.active)) throw notFound('This offer is not available');

    // Lock the wallet first: this serializes parallel purchases of the same player,
    // so the ownership check below cannot be raced.
    await wallet.lockWallet(client, userId);

    const ownedRes = await client.query(
      'SELECT cosmetic_id FROM player_inventories WHERE user_id = $1 AND cosmetic_id = ANY($2::text[])',
      [userId, items.map((i) => i.id)]
    );
    if (ownedRes.rowCount > 0) {
      throw conflict(items.length === 1 ? 'You already own this item' : 'You already own part of this bundle', {
        ownedItems: ownedRes.rows.map((r) => r.cosmetic_id),
      });
    }

    const purchaseRes = await client.query(
      'INSERT INTO purchases (user_id, offer_id, offer_ref, price_paid) VALUES ($1, $2, $3, $4) RETURNING id, created_at',
      [userId, offer.id, offer.offer_id, offer.price]
    );
    const purchaseId = purchaseRes.rows[0].id;

    const balance = await wallet.applyDelta(client, userId, -offer.price, {
      reason: 'purchase',
      referenceType: 'purchase',
      referenceId: purchaseId,
    });

    for (const item of items) {
      await client.query('INSERT INTO purchase_items (purchase_id, cosmetic_id) VALUES ($1, $2)', [purchaseId, item.id]);
      await client.query(
        "INSERT INTO player_inventories (user_id, cosmetic_id, source) VALUES ($1, $2, 'purchase')",
        [userId, item.id]
      );
    }

    return {
      purchaseId,
      offerId: offer.offer_id,
      pricePaid: offer.price,
      items: items.map((i) => ({ id: i.id, name: i.name })),
      balance,
      purchasedAt: purchaseRes.rows[0].created_at,
    };
  });
}

async function getPurchaseHistory(userId, { limit = 50, offset = 0 } = {}) {
  const { rows } = await db.query(
    `SELECT p.id, p.offer_ref, p.price_paid, p.created_at,
            json_agg(json_build_object('id', c.id, 'name', c.name, 'type', c.type) ORDER BY c.name) AS items
       FROM purchases p
       JOIN purchase_items pi ON pi.purchase_id = p.id
       JOIN cosmetics c ON c.id = pi.cosmetic_id
      WHERE p.user_id = $1
      GROUP BY p.id
      ORDER BY p.created_at DESC
      LIMIT $2 OFFSET $3`,
    [userId, limit, offset]
  );
  return rows.map((r) => ({
    purchaseId: r.id,
    offerId: r.offer_ref,
    pricePaid: r.price_paid,
    purchasedAt: r.created_at,
    items: r.items,
  }));
}

// ---------------------------------------------------------------
// Rotation (driven by data/shop.json)
// ---------------------------------------------------------------

async function getState(client, key, fallback) {
  const { rows } = await client.query('SELECT value FROM shop_state WHERE key = $1', [key]);
  return rows[0] ? rows[0].value : fallback;
}

async function setState(client, key, value) {
  await client.query(
    `INSERT INTO shop_state (key, value) VALUES ($1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [key, value]
  );
}

// Picks the current daily/featured offers from the pools in shop.json.
// Same period + same salt + same files always give the same selection.
// Does nothing if the current selection was already applied (unless force is set).
async function applyRotation({ force = false } = {}) {
  const { shop, hash } = loadAll();
  const intervalMs = Math.round(shop.rotation.intervalHours * 3600 * 1000);
  const period = Math.floor(Date.now() / intervalMs);
  const startsAt = new Date(period * intervalMs);
  const endsAt = new Date((period + 1) * intervalMs);
  const counts = { daily: shop.rotation.dailyCount, featured: shop.rotation.featuredCount };

  return db.withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [ROTATION_LOCK_ID]);

    const salt = await getState(client, 'rotation_salt', '0');
    const key = `${period}:${salt}:${hash}`;
    if (!force && (await getState(client, 'rotation', null)) === key) {
      return { changed: false, period };
    }

    const selected = {};
    for (const section of SECTIONS) {
      const pool = shop[section].map((o) => o.offerId).sort();
      selected[section] = seededShuffle(pool, `${period}:${salt}:${section}`).slice(0, counts[section]);

      await client.query(
        "UPDATE shop_offers SET active = FALSE WHERE source = 'config' AND section = $1 AND offer_id <> ALL($2::text[])",
        [section, selected[section]]
      );
      await client.query(
        `UPDATE shop_offers SET active = TRUE, starts_at = $2, ends_at = $3
          WHERE source = 'config' AND section = $1 AND offer_id = ANY($4::text[])`,
        [section, startsAt, endsAt, selected[section]]
      );
    }

    await setState(client, 'rotation', key);
    logger.info(
      `Shop rotation applied (period ${period}): daily=[${selected.daily.join(', ')}] featured=[${selected.featured.join(', ')}]`
    );
    return { changed: true, period, selected, startsAt, endsAt };
  });
}

// Admin: draw a new selection right now, even though the period has not ended.
async function reroll() {
  await db.withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [ROTATION_LOCK_ID]);
    const salt = parseInt(await getState(client, 'rotation_salt', '0'), 10) || 0;
    await setState(client, 'rotation_salt', String(salt + 1));
  });
  return applyRotation({ force: true });
}

// ---------------------------------------------------------------
// Admin: manual offers
// ---------------------------------------------------------------

async function listAllOffers() {
  const { rows } = await db.query(`${OFFER_SELECT} GROUP BY o.id ORDER BY o.section, o.active DESC, o.sort_order, o.offer_id`);
  return rows.map((r) => ({
    ...mapOffer(r, null),
    source: r.source,
    active: r.active,
    sortOrder: r.sort_order,
    live: r.active && r.starts_at <= new Date() && (!r.ends_at || r.ends_at > new Date()),
  }));
}

async function assertCosmeticsExist(client, ids) {
  const { rows } = await client.query('SELECT id FROM cosmetics WHERE id = ANY($1::text[]) AND active = TRUE', [ids]);
  const found = new Set(rows.map((r) => r.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) throw badRequest(`Unknown or inactive cosmetics: ${missing.join(', ')}`);
}

async function createOffer(input) {
  return db.withTransaction(async (client) => {
    await assertCosmeticsExist(client, input.items);

    let created;
    try {
      created = await client.query(
        `INSERT INTO shop_offers (offer_id, section, name, price, sort_order, source, active, starts_at, ends_at)
         VALUES ($1, $2, $3, $4, $5, 'manual', $6, COALESCE($7, now()), $8)
         RETURNING id`,
        [input.offerId, input.section, input.name || null, input.price, input.sortOrder, input.active, input.startsAt || null, input.endsAt || null]
      );
    } catch (err) {
      if (err.code === '23505') throw conflict(`An offer with id "${input.offerId}" already exists`);
      if (err.code === '23514') throw badRequest('endsAt must be after startsAt');
      throw err;
    }

    for (const itemId of input.items) {
      await client.query('INSERT INTO shop_offer_items (offer_id, cosmetic_id) VALUES ($1, $2)', [created.rows[0].id, itemId]);
    }
    return { offerId: input.offerId };
  });
}

async function updateOffer(offerId, patch) {
  return db.withTransaction(async (client) => {
    const { rows } = await client.query('SELECT id, source FROM shop_offers WHERE offer_id = $1 FOR UPDATE', [offerId]);
    const offer = rows[0];
    if (!offer) throw notFound('Offer not found');

    if (offer.source === 'config' && (patch.items || patch.section || patch.price !== undefined || patch.name !== undefined)) {
      throw badRequest('This offer is managed by data/shop.json. Edit the file for price/items, or only change active/timing here.');
    }

    const sets = [];
    const params = [offer.id];
    const add = (column, value) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (patch.name !== undefined) add('name', patch.name);
    if (patch.section !== undefined) add('section', patch.section);
    if (patch.price !== undefined) add('price', patch.price);
    if (patch.sortOrder !== undefined) add('sort_order', patch.sortOrder);
    if (patch.active !== undefined) add('active', patch.active);
    if (patch.startsAt !== undefined) add('starts_at', patch.startsAt);
    if (patch.endsAt !== undefined) add('ends_at', patch.endsAt);

    if (sets.length) {
      try {
        await client.query(`UPDATE shop_offers SET ${sets.join(', ')} WHERE id = $1`, params);
      } catch (err) {
        if (err.code === '23514') throw badRequest('endsAt must be after startsAt');
        throw err;
      }
    }

    if (patch.items) {
      await assertCosmeticsExist(client, patch.items);
      await client.query('DELETE FROM shop_offer_items WHERE offer_id = $1', [offer.id]);
      for (const itemId of patch.items) {
        await client.query('INSERT INTO shop_offer_items (offer_id, cosmetic_id) VALUES ($1, $2)', [offer.id, itemId]);
      }
    }
    return { offerId };
  });
}

async function deleteOffer(offerId) {
  const { rows } = await db.query('SELECT id, source FROM shop_offers WHERE offer_id = $1', [offerId]);
  if (!rows[0]) throw notFound('Offer not found');
  if (rows[0].source === 'config') {
    throw badRequest('This offer is managed by data/shop.json. Remove it from the file, or set it inactive instead.');
  }
  await db.query('DELETE FROM shop_offers WHERE id = $1', [rows[0].id]);
  return { offerId, deleted: true };
}

module.exports = {
  getShop,
  purchase,
  getPurchaseHistory,
  applyRotation,
  reroll,
  listAllOffers,
  createOffer,
  updateOffer,
  deleteOffer,
};
