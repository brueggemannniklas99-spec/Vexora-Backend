'use strict';

const crypto = require('crypto');
const db = require('../db/pool');
const config = require('../config');
const mmConfig = require('./matchmakingConfig');
const sessions = require('./sessionService');
const { withMatchmakingLock } = require('./matchmakingLock');
const { sha256Hex, safeEqual } = require('../middleware/gameServerAuth');
const { unauthorized, badRequest, conflict, notFound, forbidden } = require('../utils/errors');

// Called when a server dies, restarts or shuts down: whatever session it was running is ended.
// Lobbies that never started go back to the queue, running matches are aborted.
async function handleServerLoss(client, notify, serverId, reason) {
  const { rows } = await client.query('SELECT current_session_id FROM game_servers WHERE id = $1 FOR UPDATE', [serverId]);
  const sessionId = rows[0] && rows[0].current_session_id;
  if (!sessionId) return;

  const s = (await client.query('SELECT status FROM game_sessions WHERE id = $1', [sessionId])).rows[0];
  if (!s) return;
  if (s.status === 'in_progress') {
    await sessions.finishSession(client, notify, sessionId, { aborted: true, reason });
  } else {
    await sessions.cancelSession(client, notify, sessionId, reason, { requeue: true });
  }
  await client.query('UPDATE game_servers SET current_session_id = NULL WHERE id = $1', [serverId]);
}

async function register(registrationKey, input) {
  if (!registrationKey || !safeEqual(registrationKey, config.gameServers.registrationKey)) {
    throw unauthorized('Invalid registration key');
  }

  const mm = mmConfig.get();
  if (!mm.regions.includes(input.region)) {
    throw badRequest(`Unknown region "${input.region}". Allowed: ${mm.regions.join(', ')}`);
  }
  const unknownModes = input.gameModes.filter((m) => !mm.gameModes[m]);
  if (unknownModes.length) {
    throw badRequest(`Unknown game modes: ${unknownModes.join(', ')}. Allowed: ${Object.keys(mm.gameModes).join(', ')}`);
  }

  const token = crypto.randomBytes(32).toString('hex');

  const serverId = await withMatchmakingLock(async (client, notify) => {
    const existing = await client.query('SELECT id FROM game_servers WHERE address = $1 AND port = $2 FOR UPDATE', [
      input.address,
      input.port,
    ]);
    if (existing.rows[0]) {
      // Same address and port registering again means the server restarted.
      await handleServerLoss(client, notify, existing.rows[0].id, 'server_restarted');
    }

    const { rows } = await client.query(
      `INSERT INTO game_servers (name, address, port, region, game_modes, status, build_version, token_hash, last_heartbeat_at, registered_at)
       VALUES ($1, $2, $3, $4, $5, 'starting', $6, $7, now(), now())
       ON CONFLICT (address, port) DO UPDATE SET
         name = EXCLUDED.name, region = EXCLUDED.region, game_modes = EXCLUDED.game_modes,
         build_version = EXCLUDED.build_version, token_hash = EXCLUDED.token_hash,
         status = 'starting', current_session_id = NULL, last_heartbeat_at = now(), registered_at = now()
       RETURNING id`,
      [input.name, input.address, input.port, input.region, input.gameModes, input.buildVersion || null, sha256Hex(token)]
    );
    return rows[0].id;
  });

  return {
    serverId,
    serverToken: token,
    heartbeatIntervalSeconds: Math.max(2, Math.floor(config.gameServers.heartbeatTimeoutSeconds / 3)),
    heartbeatTimeoutSeconds: config.gameServers.heartbeatTimeoutSeconds,
    note: 'Store serverToken now, it is shown only once. Call POST /api/gameservers/:serverId/ready when the server can accept a match.',
  };
}

// The server says it can accept a match.
async function markReady(serverId) {
  return withMatchmakingLock(async (client) => {
    const { rows } = await client.query('SELECT status, current_session_id FROM game_servers WHERE id = $1 FOR UPDATE', [serverId]);
    const s = rows[0];
    if (!s) throw notFound('Server not found');
    if (s.status === 'draining') throw conflict('Server is draining and cannot accept new matches');
    if (s.current_session_id) throw conflict('Server is currently running a session');

    await client.query("UPDATE game_servers SET status = 'ready', last_heartbeat_at = now() WHERE id = $1", [serverId]);
    return { serverId, status: 'ready' };
  });
}

async function sessionForServer(client, sessionId) {
  if (!sessionId) return null;
  const { rows } = await client.query(
    `SELECT s.id, s.status, s.region, s.game_mode, s.min_players, s.max_players
       FROM game_sessions s WHERE s.id = $1`,
    [sessionId]
  );
  const s = rows[0];
  if (!s) return null;

  const players = await client.query(
    `SELECT u.account_id, p.display_name, sp.status
       FROM session_players sp
       JOIN users u ON u.id = sp.user_id
       JOIN player_profiles p ON p.user_id = sp.user_id
      WHERE sp.session_id = $1 AND sp.status <> 'left'
      ORDER BY sp.joined_at`,
    [sessionId]
  );
  return {
    sessionId: s.id,
    status: s.status,
    region: s.region,
    gameMode: s.game_mode,
    minPlayers: s.min_players,
    maxPlayers: s.max_players,
    players: players.rows.map((r) => ({ accountId: r.account_id, displayName: r.display_name, status: r.status })),
  };
}

// Server keep-alive. The answer tells the server which session (if any) it has to run.
async function heartbeat(serverId) {
  const { rows } = await db.query(
    'UPDATE game_servers SET last_heartbeat_at = now() WHERE id = $1 RETURNING status, current_session_id',
    [serverId]
  );
  const s = rows[0];
  if (!s) throw notFound('Server not found');

  const session = await sessionForServer(db, s.current_session_id);
  return {
    ok: true,
    serverStatus: s.status,
    session,
    // A server that timed out is offline until it reports ready again.
    action: s.status === 'offline' ? 'call_ready' : null,
  };
}

async function shutdown(serverId) {
  await withMatchmakingLock(async (client, notify) => {
    await handleServerLoss(client, notify, serverId, 'server_shutdown');
    await client.query("UPDATE game_servers SET status = 'offline' WHERE id = $1", [serverId]);
  });
  return { serverId, status: 'offline' };
}

async function setSessionState(serverId, sessionId, to) {
  return withMatchmakingLock((client, notify) => sessions.transition(client, notify, { sessionId, serverId, to }));
}

async function playerEvent(serverId, sessionId, accountId, event) {
  return withMatchmakingLock((client, notify) =>
    sessions.recordPlayerEvent(client, notify, { sessionId, serverId, accountId, event })
  );
}

async function finish(serverId, sessionId, { results, durationSeconds }) {
  return withMatchmakingLock(async (client, notify) => {
    const { rows } = await client.query('SELECT server_id, status FROM game_sessions WHERE id = $1', [sessionId]);
    if (!rows[0]) throw notFound('Session not found');
    if (rows[0].server_id !== serverId) throw forbidden('This session is not assigned to your server');
    if (rows[0].status !== 'in_progress' && rows[0].status !== 'server_ready') {
      throw conflict(`Session is "${rows[0].status}" and cannot be finished`);
    }
    const outcome = await sessions.finishSession(client, notify, sessionId, { results, durationSeconds });
    return { sessionId, status: 'finished', ...outcome };
  });
}

// The game server asks whether a connecting player really belongs to its session.
async function verifyPlayer(serverId, accountId, joinToken) {
  const { rows } = await db.query(
    `SELECT s.id AS session_id, s.status, u.account_id, p.display_name, p.loadout
       FROM session_players sp
       JOIN game_sessions s ON s.id = sp.session_id
       JOIN users u ON u.id = sp.user_id
       JOIN player_profiles p ON p.user_id = sp.user_id
      WHERE s.server_id = $1 AND s.status IN ('server_ready', 'in_progress')
        AND u.account_id = $2 AND sp.join_token = $3 AND sp.status <> 'left'`,
    [serverId, accountId, joinToken]
  );
  const r = rows[0];
  if (!r) throw forbidden('Player is not allowed to join this server');
  return { valid: true, sessionId: r.session_id, accountId: r.account_id, displayName: r.display_name, loadout: r.loadout };
}

module.exports = { register, markReady, heartbeat, shutdown, setSessionState, playerEvent, finish, verifyPlayer, handleServerLoss };
