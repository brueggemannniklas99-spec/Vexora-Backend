'use strict';

const { z } = require('zod');
const shopService = require('../services/shopService');
const catalogService = require('../services/catalogService');
const inventoryService = require('../services/inventoryService');
const { COSMETIC_TYPES } = require('../services/dataFiles');

const purchaseSchema = z.object({ offerId: z.string().trim().min(1).max(80) });

const pageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const cosmeticsQuerySchema = pageSchema.extend({
  type: z.enum(COSMETIC_TYPES).optional(),
  search: z.string().trim().min(1).max(60).optional(),
});

const inventoryQuerySchema = z.object({ type: z.enum(COSMETIC_TYPES).optional() });
const inventoryPatchSchema = z.object({ favorite: z.boolean().optional(), seen: z.boolean().optional() })
  .refine((value) => Object.keys(value).length > 0, 'Provide favorite and/or seen');

async function getShop(req, res) {
  res.json(await shopService.getShop(req.user ? req.user.id : null));
}

async function purchase(req, res) {
  const { offerId } = purchaseSchema.parse(req.body);
  res.status(201).json(await shopService.purchase(req.user.id, offerId));
}

async function purchaseHistory(req, res) {
  const page = pageSchema.parse(req.query);
  res.json({ purchases: await shopService.getPurchaseHistory(req.user.id, page) });
}

async function listCosmetics(req, res) {
  const query = cosmeticsQuerySchema.parse(req.query);
  res.json({ cosmetics: await catalogService.listCosmetics(query) });
}

async function inventory(req, res) {
  const { type } = inventoryQuerySchema.parse(req.query);
  res.json({ items: await inventoryService.listInventory(req.user.id, { type }) });
}

async function updateInventoryItem(req, res) {
  const cosmeticId = z.string().min(1).max(120).parse(req.params.cosmeticId);
  res.json(await inventoryService.updateInventoryItem(req.user.id, cosmeticId, inventoryPatchSchema.parse(req.body)));
}

module.exports = { getShop, purchase, purchaseHistory, listCosmetics, inventory, updateInventoryItem };
