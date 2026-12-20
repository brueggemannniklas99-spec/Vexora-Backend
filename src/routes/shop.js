'use strict';

const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { authenticate, optionalAuthenticate } = require('../middleware/auth');
const controller = require('../controllers/shopController');

const router = express.Router();

router.get('/', optionalAuthenticate, asyncHandler(controller.getShop));
router.get('/purchases', authenticate, asyncHandler(controller.purchaseHistory));
router.post('/purchase', authenticate, asyncHandler(controller.purchase));

module.exports = router;
