'use strict';

const { z } = require('zod');
const profileService = require('../services/profileService');

const displayNameSchema = z.object({
  displayName: z.string().trim().min(3).max(24),
});
const loadoutSchema = z.object({
  slot: z.enum(['character', 'backpack', 'pickaxe', 'glider', 'wrap', 'emote']),
  cosmeticId: z.string().trim().min(1).max(120).nullable(),
  index: z.number().int().min(0).max(5).optional(),
});

async function getProfile(req, res) {
  res.json(await profileService.getProfile(req.user.id));
}

async function updateDisplayName(req, res) {
  const { displayName } = displayNameSchema.parse(req.body);
  res.json(await profileService.updateDisplayName(req.user.id, displayName));
}

async function setLoadoutItem(req, res) {
  const input = loadoutSchema.parse(req.body);
  res.json({ loadout: await profileService.setLoadoutItem(req.user.id, input.slot, input.cosmeticId, input.index ?? 0) });
}

module.exports = { getProfile, updateDisplayName, setLoadoutItem };
