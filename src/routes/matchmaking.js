'use strict';

const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { authenticate } = require('../middleware/auth');
const c = require('../controllers/matchmakingController');

const router = express.Router();

// Public: regions, game modes and live player/server counts.
router.get('/info', asyncHandler(c.info));

router.use(authenticate);
router.post('/queue', asyncHandler(c.enqueue));
router.delete('/queue', asyncHandler(c.leave));
router.get('/status', asyncHandler(c.status));

module.exports = router;
