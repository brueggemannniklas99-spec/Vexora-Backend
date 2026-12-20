'use strict';

const { z } = require('zod');
const adminService = require('../services/adminService');
const shopService = require('../services/shopService');
const catalogService = require('../services/catalogService');
const inventoryService = require('../services/inventoryService');

const uuid = z.string().uuid();
const idParam = z.object({ id: uuid });
const offerIdParam = z.object({ offerId: z.string().min(1).max(80) });
const offerIdPattern = /^[A-Za-z0-9_.-]+$/;

const listPlayersQuery = z.object({
  search: z.string().trim().min(1).max(60).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const updatePlayerBody = z
  .object({
    banned: z.boolean().optional(),
    banReason: z.string().trim().max(200).optional(),
    role: z.enum(['player', 'moderator', 'admin']).optional(),
  })
  .refine((v) => v.banned !== undefined || v.role !== undefined, 'Provide "banned" and/or "role"');

const vbucksBody = z.object({
  amount: z
    .number()
    .int()
    .refine((v) => v !== 0, 'Amount must not be 0')
    .refine((v) => Math.abs(v) <= 1000000000, 'Amount is too large'),
  reason: z.string().trim().max(200).optional(),
});

const grantBody = z.object({ cosmeticId: z.string().trim().min(1).max(120) });

const isoDate = z.string().datetime({ offset: true });

const createOfferBody = z.object({
  offerId: z.string().regex(offerIdPattern).max(80),
  section: z.enum(['daily', 'featured']),
  name: z.string().trim().min(1).max(80).optional(),
  price: z.number().int().positive().max(1000000),
  items: z.array(z.string().min(1)).min(1).max(10),
  sortOrder: z.number().int().default(0),
  active: z.boolean().default(true),
  startsAt: isoDate.optional(),
  endsAt: isoDate.nullable().optional(),
});

const updateOfferBody = z
  .object({
    section: z.enum(['daily', 'featured']).optional(),
    name: z.string().trim().min(1).max(80).nullable().optional(),
    price: z.number().int().positive().max(1000000).optional(),
    items: z.array(z.string().min(1)).min(1).max(10).optional(),
    sortOrder: z.number().int().optional(),
    active: z.boolean().optional(),
    startsAt: isoDate.optional(),
    endsAt: isoDate.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'Provide at least one field to change');

async function stats(req, res) {
  res.json(await adminService.getStats());
}

async function listPlayers(req, res) {
  res.json(await adminService.listPlayers(listPlayersQuery.parse(req.query)));
}

async function getPlayer(req, res) {
  const { id } = idParam.parse(req.params);
  res.json(await adminService.getPlayer(id));
}

async function updatePlayer(req, res) {
  const { id } = idParam.parse(req.params);
  const patch = updatePlayerBody.parse(req.body);
  res.json(await adminService.updatePlayer(id, patch, req.user.id));
}

async function adjustVbucks(req, res) {
  const { id } = idParam.parse(req.params);
  const { amount, reason } = vbucksBody.parse(req.body);
  res.json(await adminService.adjustVbucks(id, amount, reason, req.user.id));
}

async function grantCosmetic(req, res) {
  const { id } = idParam.parse(req.params);
  const { cosmeticId } = grantBody.parse(req.body);
  res.status(201).json(await inventoryService.grantCosmetic(id, cosmeticId));
}

async function listOffers(req, res) {
  res.json({ offers: await shopService.listAllOffers() });
}

async function createOffer(req, res) {
  res.status(201).json(await shopService.createOffer(createOfferBody.parse(req.body)));
}

async function updateOffer(req, res) {
  const { offerId } = offerIdParam.parse(req.params);
  res.json(await shopService.updateOffer(offerId, updateOfferBody.parse(req.body)));
}

async function deleteOffer(req, res) {
  const { offerId } = offerIdParam.parse(req.params);
  res.json(await shopService.deleteOffer(offerId));
}

// Re-reads data/cosmetics.json and data/shop.json and applies them without a restart.
async function reloadCatalog(req, res) {
  const synced = await catalogService.syncFromFiles();
  const rotation = await shopService.applyRotation();
  res.json({ synced, rotation });
}

async function rerollShop(req, res) {
  res.json(await shopService.reroll());
}

module.exports = {
  stats,
  listPlayers,
  getPlayer,
  updatePlayer,
  adjustVbucks,
  grantCosmetic,
  listOffers,
  createOffer,
  updateOffer,
  deleteOffer,
  reloadCatalog,
  rerollShop,
};
