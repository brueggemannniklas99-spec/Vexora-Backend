'use strict';

// Admin views and actions for game servers, sessions and the matchmaking queue.

const db = require('../db/pool');
const config = require('../config');
const sessions = require('./sessionService');
const gameServers = require('./gameServerService');
const { withMatchmakingLock } = require('./matchmakingLock');
const { notFound, conflict, badRequest } = require('../utils/errors');

async function listServers() {
  const { rows } = await db.query(
    `SELECT g.id, g.name, g.address, g.port, g.region, g.game_modes, g.status, g.build_version,
            g.current_session_id, g.last_heartbeat_at, g.registered_at,
            extract(epoch FROM (now() - g.last_heartbeat_at))::int AS heartbeat_age_seconds
       FROM game_servers g ORDER BY g.region, g.name`
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    address: r.address,
    port: r.port,
    region: r.region,
    gameModes: r.game_modes,
    status: r.status,
    buildVersion: r.build_version,
    currentSessionId: r.current_session_id,
    lastHeartbeatAt: r.last_heartbeat_at,
    heartbeatAgeSeconds: r.heartbeat_age_seconds,
    registeredAt: r.registered_at,
    healthy: r.status !== 'offline' && r.heartbeat_age_seconds <= config.gameServers.heartbeatTimeoutSeconds,
  }));
}

async function updateServer(serverId, status) {
  return withMatchmakingLock(async (client, notify) => {
    const server = (await client.query('SELECT id, current_session_id FROM game_servers WHERE id = $1 FOR UPDATE', [serverId])).rows[0];
    if (!server) throw notFound('Server not found');

    if (status === 'offline') {
      await gameServers.handleServerLoss(client, notify, serverId, 'admin_offline');
      await client.query("UPDATE game_servers SET status = 'offline' WHERE id = $1", [serverId]);
    } else if (status === 'draining') {
      // A running match finishes first; an idle server just goes offline.
      await client.query('UPDATE game_servers SET status = $2 WHERE id = $1', [serverId, server.current_session_id ? 'draining' : 'offline']);
    } else {
      throw badRequest('status must be "draining" or "offline"');
    }
    return { serverId, status: server.current_session_id && status === 'draining' ? 'draining' : 'offline' };
  });
}

async function deleteServer(serverId) {
  return withMatchmakingLock(async (client) => {
    const server = (await client.query('SELECT current_session_id FROM game_servers WHERE id = $1 FOR UPDATE', [serverId])).rows[0];
    if (!server) throw notFound('Server not found');
    if (server.current_session_id) throw conflict('Server is running a session. Set it to offline first.');
    await client.query('DELETE FROM game_servers WHERE id = $1', [serverId]);
    return { serverId, deleted: true };
  });
}

async function listSessions({ status = 'active', limit = 50, offset = 0 }) {
  const params = [];
  let where;
  if (status === 'active') where = "s.status NOT IN ('finished', 'cancelled')";
  else if (status === 'all') where = 'TRUE';
  else {
    params.push(status);
    where = `s.status = $${params.length}`;
  }
  params.push(limit, offset);

  const { rows } = await db.query(
    `SELECT s.id, s.status, s.region, s.game_mode, s.min_players, s.max_players, s.created_at, s.started_at, s.ended_at,
            s.end_reason, s.updated_at, g.name AS server_name,
            count(sp.user_id) FILTER (WHERE sp.status <> 'left')::int AS players,
            count(sp.user_id) FILTER (WHERE sp.status = 'connected')::int AS connected
       FROM game_sessions s
       LEFT JOIN game_servers g ON g.id = s.server_id
       LEFT JOIN session_players sp ON sp.session_id = s.id
      WHERE ${where}
      GROUP BY s.id, g.name
      ORDER BY s.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    region: r.region,
    gameMode: r.game_mode,
    players: r.players,
    connectedPlayers: r.connected,
    minPlayers: r.min_players,
    maxPlayers: r.max_players,
    server: r.server_name,
    createdAt: r.created_at,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    endReason: r.end_reason,
    updatedAt: r.updated_at,
  }));
}

async function getSession(sessionId) {
  const s = (
    await db.query(
      `SELECT s.*, g.name AS server_name, g.address, g.port
         FROM game_sessions s LEFT JOIN game_servers g ON g.id = s.server_id WHERE s.id = $1`,
      [sessionId]
    )
  ).rows[0];
  if (!s) throw notFound('Session not found');

  const players = await db.query(
    `SELECT u.account_id, u.username, p.display_name, sp.status, sp.party_id, sp.joined_at, sp.connected_at, sp.left_at
       FROM session_players sp
       JOIN users u ON u.id = sp.user_id
       JOIN player_profiles p ON p.user_id = sp.user_id
      WHERE sp.session_id = $1 ORDER BY sp.joined_at`,
    [sessionId]
  );
  return {
    id: s.id,
    status: s.status,
    region: s.region,
    gameMode: s.game_mode,
    minPlayers: s.min_players,
    maxPlayers: s.max_players,
    server: s.server_id ? { id: s.server_id, name: s.server_name, address: s.address, port: s.port } : null,
    createdAt: s.created_at,
    closedAt: s.closed_at,
    startedAt: s.started_at,
    endedAt: s.ended_at,
    endReason: s.end_reason,
    players: players.rows.map((p) => ({
      accountId: p.account_id,
      username: p.username,
      displayName: p.display_name,
      status: p.status,
      partyId: p.party_id,
      joinedAt: p.joined_at,
      connectedAt: p.connected_at,
      leftAt: p.left_at,
    })),
  };
}

async function cancelSession(sessionId, { requeue = false } = {}) {
  return withMatchmakingLock(async (client, notify) => {
    const s = (await client.query('SELECT status FROM game_sessions WHERE id = $1', [sessionId])).rows[0];
    if (!s) throw notFound('Session not found');
    if (s.status === 'finished' || s.status === 'cancelled') throw conflict(`Session is already ${s.status}`);

    if (s.status === 'in_progress') {
      await sessions.finishSession(client, notify, sessionId, { aborted: true, reason: 'admin_cancelled' });
    } else {
      await sessions.cancelSession(client, notify, sessionId, 'admin_cancelled', { requeue });
    }
    return { sessionId, cancelled: true };
  });
}

async function queueOverview() {
  const summary = (
    await db.query(
      `SELECT region, game_mode, count(*)::int AS queued, min(enqueued_at) AS oldest
         FROM matchmaking_queue WHERE status = 'queued' GROUP BY 1, 2 ORDER BY 1, 2`
    )
  ).rows;
  const entries = (
    await db.query(
      `SELECT q.id, u.username, u.account_id, q.region, q.game_mode, q.status, q.party_id, q.enqueued_at, q.last_seen_at,
              q.matched_session_id
         FROM matchmaking_queue q JOIN users u ON u.id = q.user_id
        WHERE q.status = 'queued'
           OR (q.status = 'matched' AND q.matched_session_id IN
                (SELECT id FROM game_sessions WHERE status IN ('waiting_for_players', 'matchmaking')))
        ORDER BY q.enqueued_at LIMIT 500`
    )
  ).rows;
  return {
    summary: summary.map((r) => ({ region: r.region, gameMode: r.game_mode, queued: r.queued, oldestEnqueuedAt: r.oldest })),
    entries: entries.map((e) => ({
      username: e.username,
      accountId: e.account_id,
      region: e.region,
      gameMode: e.game_mode,
      status: e.status,
      partyId: e.party_id,
      sessionId: e.matched_session_id,
      enqueuedAt: e.enqueued_at,
      lastSeenAt: e.last_seen_at,
    })),
  };
}

module.exports = { listServers, updateServer, deleteServer, listSessions, getSession, cancelSession, queueOverview };
