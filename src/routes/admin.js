'use strict';

const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { authenticate, requireAdmin } = require('../middleware/auth');
const c = require('../controllers/adminController');
const ops = require('../controllers/adminOpsController');

const router = express.Router();

router.use(authenticate, requireAdmin);

router.get('/stats', asyncHandler(c.stats));

router.get('/players', asyncHandler(c.listPlayers));
router.get('/players/:id', asyncHandler(c.getPlayer));
router.patch('/players/:id', asyncHandler(c.updatePlayer));
router.post('/players/:id/vbucks', asyncHandler(c.adjustVbucks));
router.post('/players/:id/cosmetics', asyncHandler(c.grantCosmetic));

router.get('/shop/offers', asyncHandler(c.listOffers));
router.post('/shop/offers', asyncHandler(c.createOffer));
router.patch('/shop/offers/:offerId', asyncHandler(c.updateOffer));
router.delete('/shop/offers/:offerId', asyncHandler(c.deleteOffer));
router.post('/shop/reload', asyncHandler(c.reloadCatalog));
router.post('/shop/reroll', asyncHandler(c.rerollShop));

router.get('/servers', asyncHandler(ops.listServers));
router.patch('/servers/:id', asyncHandler(ops.updateServer));
router.delete('/servers/:id', asyncHandler(ops.deleteServer));

router.get('/sessions', asyncHandler(ops.listSessions));
router.get('/sessions/:id', asyncHandler(ops.getSession));
router.post('/sessions/:id/cancel', asyncHandler(ops.cancelSession));

router.get('/matchmaking/queue', asyncHandler(ops.queue));

module.exports = router;
