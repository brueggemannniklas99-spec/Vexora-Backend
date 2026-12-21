'use strict';

const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { authenticate } = require('../middleware/auth');
const controller = require('../controllers/shopController');

const router = express.Router();

// Public list of all cosmetics: GET /api/cosmetics?type=outfit&search=...
router.get('/cosmetics', asyncHandler(controller.listCosmetics));
// The logged-in player's owned cosmetics: GET /api/inventory?type=pickaxe
router.get('/inventory', authenticate, asyncHandler(controller.inventory));
router.patch('/inventory/:cosmeticId', authenticate, asyncHandler(controller.updateInventoryItem));

module.exports = router;
