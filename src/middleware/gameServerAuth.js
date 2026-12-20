'use strict';

const crypto = require('crypto');
const db = require('../db/pool');
const { unauthorized } = require('../utils/errors');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

// Constant-time comparison of two strings of any length.
function safeEqual(a, b) {
  return crypto.timingSafeEqual(Buffer.from(sha256Hex(a)), Buffer.from(sha256Hex(b)));
}

// Game servers send "Authorization: Bearer <serverToken>" (returned once by /register)
// to routes of the form /api/gameservers/:serverId/...
async function authenticateGameServer(req, res, next) {
  try {
    const [scheme, token] = (req.headers.authorization || '').split(' ');
    const serverId = req.params.serverId;
    if (scheme !== 'Bearer' || !token || !UUID_RE.test(serverId || '')) {
      throw unauthorized('Missing or invalid game server credentials');
    }

    const { rows } = await db.query('SELECT id, name, region, game_modes, status, token_hash FROM game_servers WHERE id = $1', [
      serverId,
    ]);
    const server = rows[0];
    if (!server || !server.token_hash || !safeEqual(sha256Hex(token), server.token_hash)) {
      throw unauthorized('Missing or invalid game server credentials');
    }

    req.gameServer = { id: server.id, name: server.name, region: server.region, gameModes: server.game_modes };
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = { authenticateGameServer, sha256Hex, safeEqual };
