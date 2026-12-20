'use strict';

const db = require('../db/pool');
const logger = require('../utils/logger');
const { loadAll } = require('./dataFiles');

// Copies data/cosmetics.json and the offer pools of data/shop.json into the database.
// Safe to run repeatedly. Cosmetics and config offers removed from the files are deactivated, never deleted,
// so purchase history and player inventories stay intact.
async function syncFromFiles() {
  const { cosmetics, shop } = loadAll();

  await db.withTransaction(async (client) => {
    for (const c of cosmetics) {
      await client.query(
        `INSERT INTO cosmetics (id, type, name, description, rarity, series, image_url, metadata, active)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)
         ON CONFLICT (id) DO UPDATE SET
           type = EXCLUDED.type, name = EXCLUDED.name, description = EXCLUDED.description,
           rarity = EXCLUDED.rarity, series = EXCLUDED.series, image_url = EXCLUDED.image_url,
           metadata = EXCLUDED.metadata, active = TRUE`,
        [c.id, c.type, c.name, c.description, c.rarity, c.series || null, c.image || null, JSON.stringify(c.metadata)]
      );
    }
    await client.query('UPDATE cosmetics SET active = FALSE WHERE id <> ALL($1::text[])', [cosmetics.map((c) => c.id)]);

    const configOfferIds = [];
    for (const section of ['daily', 'featured']) {
      for (const offer of shop[section]) {
        configOfferIds.push(offer.offerId);

        const upsert = await client.query(
          `INSERT INTO shop_offers (offer_id, section, name, price, sort_order, source, active)
           VALUES ($1, $2, $3, $4, $5, 'config', FALSE)
           ON CONFLICT (offer_id) DO UPDATE SET
             section = EXCLUDED.section, name = EXCLUDED.name, price = EXCLUDED.price, sort_order = EXCLUDED.sort_order
           WHERE shop_offers.source = 'config'
           RETURNING id`,
          [offer.offerId, section, offer.name || null, offer.price, offer.sortOrder]
        );
        if (upsert.rowCount === 0) {
          throw new Error(`Offer id "${offer.offerId}" in data/shop.json clashes with a manually created offer`);
        }

        const offerRowId = upsert.rows[0].id;
        await client.query('DELETE FROM shop_offer_items WHERE offer_id = $1', [offerRowId]);
        for (const itemId of offer.items) {
          await client.query('INSERT INTO shop_offer_items (offer_id, cosmetic_id) VALUES ($1, $2)', [offerRowId, itemId]);
        }
      }
    }
    await client.query("UPDATE shop_offers SET active = FALSE WHERE source = 'config' AND offer_id <> ALL($1::text[])", [
      configOfferIds,
    ]);
  });

  logger.info(`Catalog synced: ${cosmetics.length} cosmetics, offer pools daily=${shop.daily.length} featured=${shop.featured.length}.`);
  return { cosmetics: cosmetics.length, dailyPool: shop.daily.length, featuredPool: shop.featured.length };
}

async function listCosmetics({ type, search, limit = 100, offset = 0 } = {}) {
  const params = [];
  const where = ['active = TRUE'];
  if (type) {
    params.push(type);
    where.push(`type = $${params.length}`);
  }
  if (search) {
    params.push(search);
    where.push(`name ILIKE '%' || $${params.length} || '%'`);
  }
  params.push(limit, offset);

  const { rows } = await db.query(
    `SELECT id, type, name, description, rarity, series, image_url, metadata
       FROM cosmetics
      WHERE ${where.join(' AND ')}
      ORDER BY type, name
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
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
  }));
}

module.exports = { syncFromFiles, listCosmetics };
