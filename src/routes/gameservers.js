'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const asyncHandler = require('../utils/asyncHandler');
const { authenticateGameServer } = require('../middleware/gameServerAuth');
const c = require('../controllers/gameServerController');

const router = express.Router();

const registerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'rate_limited', message: 'Too many registration attempts, try again later' } },
});

// Registration uses the shared key (header "X-Registration-Key"); everything else uses the server token.
router.post('/register', registerLimiter, asyncHandler(c.register));

const server = express.Router({ mergeParams: true });
server.use(authenticateGameServer);
server.post('/ready', asyncHandler(c.ready));
server.post('/heartbeat', asyncHandler(c.heartbeat));
server.post('/shutdown', asyncHandler(c.shutdown));
server.post('/verify-player', asyncHandler(c.verifyPlayer));
server.post('/sessions/:sessionId/state', asyncHandler(c.setState));
server.post('/sessions/:sessionId/players', asyncHandler(c.playerEvent));
server.post('/sessions/:sessionId/finish', asyncHandler(c.finish));

router.use('/:serverId', server);

module.exports = router;
