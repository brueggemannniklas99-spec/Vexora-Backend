'use strict';

// Session lifecycle helpers. Every function takes a pg client inside withMatchmakingLock()
// and a `notify` Set that collects the user ids whose status changed.

const { notFound, conflict, forbidden, badRequest } = require('../utils/errors');

// What a game server may report, and from which state.
const TRANSITIONS = {
  session_created: ['server_starting', 'server_ready'],
  server_starting: ['server_ready'],
  server_ready: ['in_progress'],
};

const PRE_PLAY_STATES = ['waiting_for_players', 'matchmaking', 'session_created', 'server_starting', 'server_ready'];

// Releases the game server of a session: a normal server becomes ready again, a draining one goes offline.
const FREE_SERVER_SQL = `
  UPDATE game_servers
     SET current_session_id = NULL,
         status = CASE status WHEN 'in_use' THEN 'ready' WHEN 'draining' THEN 'offline' ELSE status END
   WHERE current_session_id = $1`;

async function lockSession(client, sessionId) {
  const { rows } = await client.query('SELECT * FROM game_sessions WHERE id = $1 FOR UPDATE', [sessionId]);
  return rows[0] || null;
}

async function activePlayerIds(client, sessionId) {
  const { rows } = await client.query("SELECT user_id FROM session_players WHERE session_id = $1 AND status <> 'left'", [
    sessionId,
  ]);
  return rows.map((r) => r.user_id);
}

// Cancels a session that never produced a match. With requeue the players go back into the queue
// (keeping their original queue time), otherwise their queue entries are cancelled.
async function cancelSession(client, notify, sessionId, reason, { requeue = false } = {}) {
  const session = await lockSession(client, sessionId);
  if (!session || session.status === 'finished' || session.status === 'cancelled') return false;

  const players = await activePlayerIds(client, sessionId);

  await client.query("UPDATE game_sessions SET status = 'cancelled', ended_at = now(), end_reason = $2 WHERE id = $1", [
    sessionId,
    reason,
  ]);
  await client.query("UPDATE session_players SET status = 'left', left_at = now() WHERE session_id = $1 AND status <> 'left'", [
    sessionId,
  ]);
  await client.query(FREE_SERVER_SQL, [sessionId]);

  if (requeue) {
    await client.query(
      `UPDATE matchmaking_queue
          SET status = 'queued', matched_session_id = NULL, last_seen_at = now(), resolved_at = NULL
        WHERE matched_session_id = $1 AND status = 'matched'`,
      [sessionId]
    );
  } else {
    await client.query(
      "UPDATE matchmaking_queue SET status = 'cancelled', resolved_at = now() WHERE matched_session_id = $1 AND status = 'matched'",
      [sessionId]
    );
  }

  players.forEach((id) => notify.add(id));
  return true;
}

// Ends a session. results = [{ accountId, placement, kills, won }] are written to match_history.
// With aborted = true (server lost, idle, too long) nothing is written to the history.
async function finishSession(client, notify, sessionId, { results = [], durationSeconds = null, aborted = false, reason = null } = {}) {
  const session = await lockSession(client, sessionId);
  if (!session) throw notFound('Session not found');
  if (session.status === 'finished' || session.status === 'cancelled') return { recorded: 0, ignored: [] };

  const playersRes = await client.query(
    `SELECT sp.user_id, u.account_id
       FROM session_players sp JOIN users u ON u.id = sp.user_id
      WHERE sp.session_id = $1`,
    [sessionId]
  );
  const byAccount = new Map(playersRes.rows.map((r) => [r.account_id, r.user_id]));

  let recorded = 0;
  const ignored = [];
  if (!aborted) {
    for (const r of results) {
      const userId = byAccount.get(r.accountId);
      if (!userId) {
        ignored.push(r.accountId);
        continue;
      }
      await client.query(
        `INSERT INTO match_history (session_id, user_id, game_mode, region, placement, kills, won, duration_seconds)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [sessionId, userId, session.game_mode, session.region, r.placement ?? null, r.kills ?? 0, r.won ?? false, durationSeconds]
      );
      recorded += 1;
    }
  }

  await client.query("UPDATE game_sessions SET status = 'finished', ended_at = now(), end_reason = $2 WHERE id = $1", [
    sessionId,
    aborted ? reason || 'aborted' : reason,
  ]);
  await client.query("UPDATE session_players SET status = 'left', left_at = now() WHERE session_id = $1 AND status <> 'left'", [
    sessionId,
  ]);
  await client.query('UPDATE matchmaking_queue SET resolved_at = now() WHERE matched_session_id = $1 AND resolved_at IS NULL', [
    sessionId,
  ]);
  await client.query(FREE_SERVER_SQL, [sessionId]);

  byAccount.forEach((userId) => notify.add(userId));
  return { recorded, ignored };
}

// A game server reports progress of its session.
async function transition(client, notify, { sessionId, serverId, to }) {
  const session = await lockSession(client, sessionId);
  if (!session) throw notFound('Session not found');
  if (session.server_id !== serverId) throw forbidden('This session is not assigned to your server');

  const allowed = TRANSITIONS[session.status] || [];
  if (!allowed.includes(to)) {
    throw conflict(`Cannot change session from "${session.status}" to "${to}"`, { allowed });
  }

  await client.query(
    `UPDATE game_sessions SET status = $2, started_at = CASE WHEN $2 = 'in_progress' THEN now() ELSE started_at END WHERE id = $1`,
    [sessionId, to]
  );
  (await activePlayerIds(client, sessionId)).forEach((id) => notify.add(id));
  return { sessionId, status: to };
}

// A game server reports that a player connected / disconnected / left.
async function recordPlayerEvent(client, notify, { sessionId, serverId, accountId, event }) {
  const session = await lockSession(client, sessionId);
  if (!session) throw notFound('Session not found');
  if (session.server_id !== serverId) throw forbidden('This session is not assigned to your server');
  if (!['server_starting', 'server_ready', 'in_progress'].includes(session.status)) {
    throw conflict(`Session is "${session.status}", player events are not accepted`);
  }

  const status = { connected: 'connected', disconnected: 'disconnected', left: 'left' }[event];
  if (!status) throw badRequest('event must be connected, disconnected or left');

  const { rows } = await client.query(
    `UPDATE session_players sp
        SET status = $3,
            connected_at = CASE WHEN $3 = 'connected' THEN COALESCE(sp.connected_at, now()) ELSE sp.connected_at END,
            left_at = CASE WHEN $3 = 'left' THEN now() ELSE sp.left_at END
       FROM users u
      WHERE sp.session_id = $1 AND u.id = sp.user_id AND u.account_id = $2
      RETURNING sp.user_id`,
    [sessionId, accountId, status]
  );
  if (!rows[0]) throw notFound('Player is not part of this session');

  await client.query('UPDATE game_sessions SET updated_at = now() WHERE id = $1', [sessionId]);
  notify.add(rows[0].user_id);
  return { accountId, status };
}

module.exports = { PRE_PLAY_STATES, FREE_SERVER_SQL, cancelSession, finishSession, transition, recordPlayerEvent, activePlayerIds };
