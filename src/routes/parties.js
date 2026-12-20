'use strict';

const express = require('express');
const asyncHandler = require('../utils/asyncHandler');
const { authenticate } = require('../middleware/auth');
const c = require('../controllers/matchmakingController');

const router = express.Router();

router.use(authenticate);
router.get('/me', asyncHandler(c.myParty));
router.post('/', asyncHandler(c.createParty));
router.post('/leave', asyncHandler(c.leaveParty));
router.post('/kick', asyncHandler(c.kickMember));
router.post('/:partyId/join', asyncHandler(c.joinParty));

module.exports = router;
