'use strict';

const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { authenticate } = require('../middleware/auth');
const controller = require('../controllers/profileController');

const router = express.Router();

router.use(authenticate);
router.get('/', asyncHandler(controller.getProfile));
router.patch('/', asyncHandler(controller.updateDisplayName));
router.patch('/loadout', asyncHandler(controller.setLoadoutItem));

module.exports = router;
