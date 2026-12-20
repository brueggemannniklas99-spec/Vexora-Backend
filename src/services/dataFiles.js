'use strict';

// Loads and validates data/cosmetics.json and data/shop.json.
// This module has no database access so it can be tested on its own.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { z } = require('zod');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
const COSMETICS_FILE = path.join(DATA_DIR, 'cosmetics.json');
const SHOP_FILE = path.join(DATA_DIR, 'shop.json');

const COSMETIC_TYPES = ['outfit', 'backpack', 'pickaxe', 'emote', 'glider', 'wrap'];
const idPattern = /^[A-Za-z0-9_.-]+$/;

const cosmeticSchema = z.object({
  id: z.string().regex(idPattern, 'Only letters, numbers, "_", "-" and "." are allowed').max(120),
  type: z.enum(COSMETIC_TYPES),
  name: z.string().min(1).max(120),
  description: z.string().max(500).default(''),
  rarity: z.string().min(1).max(30).default('common'),
  series: z.string().max(60).optional(),
  image: z.string().max(500).optional(),
  metadata: z.record(z.any()).default({}),
});

const cosmeticsFileSchema = z.object({ cosmetics: z.array(cosmeticSchema) });

const offerSchema = z.object({
  offerId: z.string().regex(idPattern, 'Only letters, numbers, "_", "-" and "." are allowed').max(80),
  name: z.string().min(1).max(80).optional(),
  price: z.number().int().positive().max(1000000),
  items: z.array(z.string()).min(1).max(10),
  sortOrder: z.number().int().default(0),
});

const shopFileSchema = z.object({
  rotation: z
    .object({
      intervalHours: z.number().positive().max(24 * 30).default(24),
      dailyCount: z.number().int().min(0).max(50).default(4),
      featuredCount: z.number().int().min(0).max(50).default(2),
    })
    .default({}),
  daily: z.array(offerSchema).default([]),
  featured: z.array(offerSchema).default([]),
});

function readJsonFile(file) {
  const name = path.basename(file);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read data/${name}: ${err.message}`);
  }
  try {
    return { raw, json: JSON.parse(raw) };
  } catch (err) {
    throw new Error(`data/${name} is not valid JSON: ${err.message}`);
  }
}

function formatZod(file, err) {
  const lines = err.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
  return new Error(`data/${file} has invalid content:\n${lines.join('\n')}`);
}

function parseWith(schema, file, json) {
  const result = schema.safeParse(json);
  if (!result.success) throw formatZod(file, result.error);
  return result.data;
}

function loadAll() {
  const cosmeticsRead = readJsonFile(COSMETICS_FILE);
  const shopRead = readJsonFile(SHOP_FILE);

  const { cosmetics } = parseWith(cosmeticsFileSchema, 'cosmetics.json', cosmeticsRead.json);
  const shop = parseWith(shopFileSchema, 'shop.json', shopRead.json);

  const cosmeticIds = new Set();
  for (const c of cosmetics) {
    if (cosmeticIds.has(c.id)) throw new Error(`data/cosmetics.json: duplicate cosmetic id "${c.id}"`);
    cosmeticIds.add(c.id);
  }

  const offerIds = new Set();
  for (const section of ['daily', 'featured']) {
    for (const offer of shop[section]) {
      if (offerIds.has(offer.offerId)) {
        throw new Error(`data/shop.json: duplicate offerId "${offer.offerId}"`);
      }
      offerIds.add(offer.offerId);

      if (new Set(offer.items).size !== offer.items.length) {
        throw new Error(`data/shop.json: offer "${offer.offerId}" lists the same item twice`);
      }
      for (const itemId of offer.items) {
        if (!cosmeticIds.has(itemId)) {
          throw new Error(
            `data/shop.json: offer "${offer.offerId}" uses "${itemId}", which does not exist in data/cosmetics.json`
          );
        }
      }
    }
  }

  const hash = crypto.createHash('sha1').update(cosmeticsRead.raw).update(shopRead.raw).digest('hex');
  return { cosmetics, shop, hash };
}

module.exports = { loadAll, COSMETIC_TYPES };
