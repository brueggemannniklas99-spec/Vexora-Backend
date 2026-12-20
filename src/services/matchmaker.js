'use strict';

// The matchmaker: a loop that moves players from the queue into lobbies, lobbies onto real game
// servers, and cleans up whatever got stuck. Every step runs inside the matchmaking lock.

const config = require('../config');
const bus = require('../utils/events');
const logger = require('../utils/logger');
const mmConfig = require('./matchmakingConfig');
const sessions = require('./sessionService');
const gameServers = require('./gameServerService');
const { withMatchmakingLock } = require('./matchmakingLock');

const sec = (n) => String(Math.round(n));

// 1. Players who left, stopped responding or waited too long.
async function expireEntries(client, notify, cfg) {
  const timedOut = await client.query(
    `UPDATE matchmaking_queue SET status = 'expired', resolved_at = now()
      WHERE status = 'queued' AND enqueued_at < now() - ($1 || ' seconds')::interval
      RETURNING user_id`,
    [sec(cfg.queueTimeoutSeconds)]
  );
  timedOut.rows.forEach((r) => notify.add(r.user_id));

  // Players in the queue or in a lobby that has no server yet must keep showing signs of life.
  const stale = await client.query(
    `UPDATE matchmaking_queue q SET status = 'disconnected', resolved_at = now()
      WHERE q.resolved_at IS NULL AND q.last_seen_at < now() - ($1 || ' seconds')::interval
        AND (q.status = 'queued'
             OR (q.status = 'matched' AND EXISTS (
                   SELECT 1 FROM game_sessions s WHERE s.id = q.matched_session_id AND s.status IN ('waiting_for_players', 'matchmaking'))))
      RETURNING q.user_id, q.matched_session_id`,
    [sec(cfg.disconnectGraceSeconds)]
  );
  for (const r of stale.rows) {
    notify.add(r.user_id);
    if (r.matched_session_id) {
      await client.query(
        "UPDATE session_players SET status = 'left', left_at = now() WHERE session_id = $1 AND user_id = $2 AND status <> 'left'",
        [r.matched_session_id, r.user_id]
      );
    }
  }
  if (stale.rowCount) logger.info(`Matchmaker: ${stale.rowCount} player(s) removed after losing connection.`);
}

// 2. Servers that stopped sending heartbeats.
async function failDeadServers(client, notify) {
  const dead = await client.query(
    `UPDATE game_servers SET status = 'offline'
      WHERE status <> 'offline' AND last_heartbeat_at < now() - ($1 || ' seconds')::interval
      RETURNING id, name`,
    [sec(config.gameServers.heartbeatTimeoutSeconds)]
  );
  for (const server of dead.rows) {
    logger.warn(`Matchmaker: game server "${server.name}" missed its heartbeat and is now offline.`);
    await gameServers.handleServerLoss(client, notify, server.id, 'server_lost');
  }
}

// 3. Put queued players into lobbies (sessions that are waiting for players).
async function fillLobbies(client, notify, cfg) {
  const queued = (
    await client.query(
      `SELECT id, user_id, party_id, region, game_mode, enqueued_at
         FROM matchmaking_queue WHERE status = 'queued' ORDER BY enqueued_at, id FOR UPDATE`
    )
  ).rows;
  if (queued.length === 0) return;

  // Parties queue together as one ticket.
  const tickets = new Map();
  for (const e of queued) {
    const key = e.party_id || e.id;
    if (!tickets.has(key)) tickets.set(key, []);
    tickets.get(key).push(e);
  }

  const lobbies = (
    await client.query(
      `SELECT s.id, s.region, s.game_mode, s.max_players,
              (SELECT count(*)::int FROM session_players sp WHERE sp.session_id = s.id AND sp.status <> 'left') AS count
         FROM game_sessions s WHERE s.status = 'waiting_for_players' ORDER BY s.created_at FOR UPDATE`
    )
  ).rows;

  for (const entries of tickets.values()) {
    const { region, game_mode: mode } = entries[0];
    const modeCfg = cfg.gameModes[mode];
    if (!modeCfg || !cfg.regions.includes(region)) continue; // config changed, the entry will time out

    let lobby = lobbies.find((l) => l.region === region && l.game_mode === mode && l.count + entries.length <= l.max_players);
    if (!lobby) {
      const created = await client.query(
        'INSERT INTO game_sessions (region, game_mode, min_players, max_players) VALUES ($1, $2, $3, $4) RETURNING id, max_players',
        [region, mode, modeCfg.minPlayers, modeCfg.maxPlayers]
      );
      lobby = { id: created.rows[0].id, region, game_mode: mode, max_players: created.rows[0].max_players, count: 0 };
      lobbies.push(lobby);
    }

    for (const e of entries) {
      await client.query("UPDATE matchmaking_queue SET status = 'matched', matched_session_id = $2 WHERE id = $1", [e.id, lobby.id]);
      await client.query(
        `INSERT INTO session_players (session_id, user_id, party_id) VALUES ($1, $2, $3)
         ON CONFLICT (session_id, user_id) DO UPDATE SET
           status = 'assigned', party_id = EXCLUDED.party_id, joined_at = now(), left_at = NULL, connected_at = NULL,
           join_token = replace(gen_random_uuid()::text, '-', '')`,
        [lobby.id, e.user_id, e.party_id]
      );
      lobby.count += 1;
      notify.add(e.user_id);
    }
  }
}

// 4. Close lobbies that are full or have waited long enough; drop empty ones.
async function closeLobbies(client, notify, cfg) {
  const lobbies = (
    await client.query(
      `SELECT s.id, s.game_mode, s.max_players, s.min_players, s.created_at,
              (SELECT count(*)::int FROM session_players sp WHERE sp.session_id = s.id AND sp.status <> 'left') AS count
         FROM game_sessions s WHERE s.status = 'waiting_for_players' FOR UPDATE`
    )
  ).rows;

  for (const lobby of lobbies) {
    if (lobby.count === 0) {
      await sessions.cancelSession(client, notify, lobby.id, 'empty');
      continue;
    }
    const startAfter = (cfg.gameModes[lobby.game_mode] || {}).startAfterSeconds ?? 30;
    const ageSeconds = (Date.now() - new Date(lobby.created_at).getTime()) / 1000;
    const full = lobby.count >= lobby.max_players;

    if (full || (lobby.count >= lobby.min_players && ageSeconds >= startAfter)) {
      await client.query("UPDATE game_sessions SET status = 'matchmaking', closed_at = now() WHERE id = $1", [lobby.id]);
      (await sessions.activePlayerIds(client, lobby.id)).forEach((id) => notify.add(id));
    }
  }
}

// 5. Give closed lobbies a real, ready game server. Without one they keep waiting.
async function assignServers(client, notify, cfg) {
  const waiting = (
    await client.query("SELECT id, region, game_mode, closed_at FROM game_sessions WHERE status = 'matchmaking' ORDER BY closed_at FOR UPDATE")
  ).rows;

  for (const s of waiting) {
    const server = (
      await client.query(
        `SELECT id FROM game_servers
          WHERE status = 'ready' AND current_session_id IS NULL AND region = $1 AND $2 = ANY(game_modes)
            AND last_heartbeat_at > now() - ($3 || ' seconds')::interval
          ORDER BY last_heartbeat_at DESC LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [s.region, s.game_mode, sec(config.gameServers.heartbeatTimeoutSeconds)]
      )
    ).rows[0];

    if (server) {
      await client.query("UPDATE game_servers SET status = 'in_use', current_session_id = $2 WHERE id = $1", [server.id, s.id]);
      await client.query("UPDATE game_sessions SET status = 'session_created', server_id = $2 WHERE id = $1", [s.id, server.id]);
      (await sessions.activePlayerIds(client, s.id)).forEach((id) => notify.add(id));
      logger.info(`Matchmaker: session ${s.id} (${s.region}/${s.game_mode}) assigned to server ${server.id}.`);
    } else if ((Date.now() - new Date(s.closed_at).getTime()) / 1000 > cfg.serverWaitSeconds) {
      // Nobody can host this match. Players go back into the queue instead of waiting on a match that cannot start.
      logger.warn(`Matchmaker: no game server for ${s.region}/${s.game_mode}, sending players back to the queue.`);
      await sessions.cancelSession(client, notify, s.id, 'no_server_available', { requeue: true });
    }
  }
}

// 6. Servers that took a session but never got it running, and matches that are idle or endless.
async function cleanupStuck(client, notify, cfg) {
  const starting = await client.query(
    `SELECT id, server_id FROM game_sessions
      WHERE status IN ('session_created', 'server_starting')
        AND updated_at < now() - ($1 || ' seconds')::interval FOR UPDATE`,
    [sec(cfg.serverStartTimeoutSeconds)]
  );
  for (const s of starting.rows) {
    logger.warn(`Matchmaker: server ${s.server_id} did not start session ${s.id} in time.`);
    // The server is marked offline first; it must report ready again to receive matches.
    await client.query("UPDATE game_servers SET status = 'offline' WHERE id = $1", [s.server_id]);
    await sessions.cancelSession(client, notify, s.id, 'server_start_timeout', { requeue: true });
  }

  const idleMinutes = String(config.gameServers.sessionIdleTimeoutMinutes);
  const idle = await client.query(
    `SELECT s.id, s.status FROM game_sessions s
      WHERE s.status IN ('server_ready', 'in_progress')
        AND s.updated_at < now() - ($1 || ' minutes')::interval
        AND NOT EXISTS (SELECT 1 FROM session_players sp WHERE sp.session_id = s.id AND sp.status = 'connected')
      FOR UPDATE`,
    [idleMinutes]
  );
  for (const s of idle.rows) {
    logger.warn(`Matchmaker: session ${s.id} had no connected players for ${idleMinutes} minutes, closing it.`);
    if (s.status === 'in_progress') {
      await sessions.finishSession(client, notify, s.id, { aborted: true, reason: 'idle' });
    } else {
      await sessions.cancelSession(client, notify, s.id, 'idle');
    }
  }

  const tooLong = await client.query(
    `SELECT id FROM game_sessions
      WHERE status = 'in_progress' AND started_at < now() - ($1 || ' minutes')::interval FOR UPDATE`,
    [String(cfg.maxMatchMinutes)]
  );
  for (const s of tooLong.rows) {
    logger.warn(`Matchmaker: session ${s.id} exceeded ${cfg.maxMatchMinutes} minutes, closing it.`);
    await sessions.finishSession(client, notify, s.id, { aborted: true, reason: 'max_duration' });
  }
}

async function tick() {
  const cfg = mmConfig.get();
  await withMatchmakingLock(async (client, notify) => {
    await expireEntries(client, notify, cfg);
    await failDeadServers(client, notify);
    await fillLobbies(client, notify, cfg);
    await closeLobbies(client, notify, cfg);
    await assignServers(client, notify, cfg);
    await cleanupStuck(client, notify, cfg);
  });
}

let timer = null;
let running = false;
let again = false;

async function run() {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    await tick();
  } catch (err) {
    logger.error('Matchmaker tick failed:', err);
  } finally {
    running = false;
    if (again) {
      again = false;
      setImmediate(run);
    }
  }
}

function start() {
  if (timer) return;
  const cfg = mmConfig.get();
  timer = setInterval(run, cfg.tickSeconds * 1000);
  timer.unref();
  bus.on('matchmaker:kick', () => setImmediate(run));
  logger.info(`Matchmaker started (tick every ${cfg.tickSeconds}s).`);
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, tick };
