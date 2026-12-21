'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const asyncHandler = require('../utils/asyncHandler');
const { authenticate } = require('../middleware/auth');
const controller = require('../controllers/authController');

const router = express.Router();

// Stricter limit on credential endpoints to slow down password guessing.
const credentialLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'rate_limited', message: 'Too many attempts, try again later' } },
});

router.post('/register', credentialLimiter, asyncHandler(controller.register));
router.post('/login', credentialLimiter, asyncHandler(controller.login));
router.post('/logout', authenticate, asyncHandler(controller.logout));
router.post('/password', authenticate, asyncHandler(controller.changePassword));
router.get('/me', authenticate, asyncHandler(controller.me));

module.exports = router;
