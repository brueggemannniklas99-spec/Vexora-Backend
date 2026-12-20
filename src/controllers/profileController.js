'use strict';

const { z } = require('zod');
const profileService = require('../services/profileService');

const displayNameSchema = z.object({
  displayName: z.string().trim().min(3).max(24),
});

async function getProfile(req, res) {
  res.json(await profileService.getProfile(req.user.id));
}

async function updateDisplayName(req, res) {
  const { displayName } = displayNameSchema.parse(req.body);
  res.json(await profileService.updateDisplayName(req.user.id, displayName));
}

module.exports = { getProfile, updateDisplayName };
