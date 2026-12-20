'use strict';

const db = require('../db/pool');
const bus = require('../utils/events');
const mmConfig = require('./matchmakingConfig');
const partyService = require('./partyService');
const { withMatchmakingLock } = require('./matchmakingLock');
const { badRequest, conflict, forbidden } = require('../utils/errors');

// ---------------------------------------------------------------
// Joining and leaving the queue
// ---------------------------------------------------------------

async function enqueue(userId, { region, gameMode }) {
  const cfg = mmConfig.get();
  if (!cfg.regions.includes(region)) {
    throw badRequest(`Unknown region "${region}". Allowed: ${cfg.regions.join(', ')}`);
  }
  const mode = cfg.gameModes[gameMode];
  if (!mode) {
    throw badRequest(`Unknown game mode "${gameMode}". Allowed: ${Object.keys(cfg.gameModes).join(', ')}`);
  }

  await withMatchmakingLock(async (client, notify) => {
    const party = await partyService.getPartyOf(client, userId);
    let memberIds = [userId];
    let partyId = null;

    if (party) {
      if (party.leader_id !== userId) throw forbidden('Only the party leader can start matchmaking');
      memberIds = (await client.query('SELECT user_id FROM party_members WHERE party_id = $1', [party.id])).rows.map((r) => r.user_id);
      partyId = party.id;
    }

    if (memberIds.length > mode.teamSize) {
      throw badRequest(`Your party has ${memberIds.length} players but "${gameMode}" allows at most ${mode.teamSize} per team`);
    }

    const busy = await client.query(partyService.ACTIVE_SQL, [memberIds]);
    if (busy.rowCount > 0) {
      throw conflict(memberIds.length > 1 ? 'A party member is already in matchmaking or a match' : 'You are already in matchmaking or a match');
    }

    const banned = await client.query('SELECT 1 FROM users WHERE id = ANY($1::uuid[]) AND banned = TRUE', [memberIds]);
    if (banned.rowCount > 0) throw forbidden('A party member is banned');

    for (const id of memberIds) {
      await client.query('INSERT INTO matchmaking_queue (user_id, party_id, region, game_mode) VALUES ($1, $2, $3, $4)', [
        id,
        partyId,
        region,
        gameMode,
      ]);
      notify.add(id);
    }
  });

  bus.emit('matchmaker:kick');
  return getStatus(userId);
}

// Leaves the queue or a lobby that has not started yet. A party leaves together.
async function leave(userId) {
  const outcome = await withMatchmakingLock(async (client, notify) => {
    const running = await client.query(
      `SELECT 1 FROM session_players sp JOIN game_sessions s ON s.id = sp.session_id
        WHERE sp.user_id = $1 AND sp.status <> 'left' AND s.status = 'in_progress'`,
      [userId]
    );
    if (running.rowCount > 0) throw conflict('Your match is already running, leave from inside the game');

    const mine = await client.query(
      "SELECT party_id FROM matchmaking_queue WHERE user_id = $1 AND status IN ('queued', 'matched') AND resolved_at IS NULL",
      [userId]
    );
    if (mine.rowCount === 0) return { left: false };

    const partyId = mine.rows[0].party_id;
    const entries = await client.query(
      `UPDATE matchmaking_queue SET status = 'cancelled', resolved_at = now()
        WHERE status IN ('queued', 'matched') AND resolved_at IS NULL
          AND (user_id = $1 OR ($2::uuid IS NOT NULL AND party_id = $2))
        RETURNING user_id`,
      [userId, partyId]
    );
    const ids = entries.rows.map((r) => r.user_id);
    await client.query(
      `UPDATE session_players sp SET status = 'left', left_at = now()
         FROM game_sessions s
        WHERE sp.session_id = s.id AND sp.user_id = ANY($1::uuid[]) AND sp.status <> 'left'
          AND s.status IN ('waiting_for_players', 'matchmaking', 'session_created', 'server_starting', 'server_ready')`,
      [ids]
    );
    ids.forEach((id) => notify.add(id));
    return { left: true };
  });
  return { ...outcome, ...(await getStatus(userId)) };
}

// ---------------------------------------------------------------
// Status
// ---------------------------------------------------------------

// Marks the player as present. Called by the WebSocket heartbeat and by status requests.
async function touch(userIds) {
  const ids = Array.isArray(userIds) ? userIds : [userIds];
  if (ids.length === 0) return;
  await db.query(
    "UPDATE matchmaking_queue SET last_seen_at = now() WHERE user_id = ANY($1::uuid[]) AND status IN ('queued', 'matched') AND resolved_at IS NULL",
    [ids]
  );
}

const STATE_MESSAGES = {
  queued: 'Waiting in the queue',
  waiting_for_players: 'Waiting for more players',
  matchmaking: 'Looking for a game server',
  session_created: 'Game server reserved',
  server_starting: 'Game server is starting',
  server_ready: 'Game server is ready, you can join now',
  in_progress: 'Match in progress',
};

async function getStatus(userId, { touchPlayer = false } = {}) {
  if (touchPlayer) await touch(userId);

  const queued = (
    await db.query(
      `SELECT region, game_mode, enqueued_at, party_id
         FROM matchmaking_queue WHERE user_id = $1 AND status = 'queued'`,
      [userId]
    )
  ).rows[0];

  if (queued) {
    const ahead = (
      await db.query(
        "SELECT count(*)::int AS n FROM matchmaking_queue WHERE status = 'queued' AND region = $1 AND game_mode = $2",
        [queued.region, queued.game_mode]
      )
    ).rows[0].n;
    return {
      state: 'queued',
      message: STATE_MESSAGES.queued,
      region: queued.region,
      gameMode: queued.game_mode,
      partyId: queued.party_id,
      queuedAt: queued.enqueued_at,
      waitSeconds: Math.max(0, Math.round((Date.now() - new Date(queued.enqueued_at).getTime()) / 1000)),
      playersInQueue: ahead,
    };
  }

  const row = (
    await db.query(
      `SELECT s.id, s.status, s.region, s.game_mode, s.min_players, s.max_players, s.created_at, s.closed_at,
              sp.join_token, sp.status AS player_status, sp.party_id,
              gs.name AS server_name, gs.address, gs.port,
              (SELECT count(*)::int FROM session_players x WHERE x.session_id = s.id AND x.status <> 'left') AS players
         FROM session_players sp
         JOIN game_sessions s ON s.id = sp.session_id
         LEFT JOIN game_servers gs ON gs.id = s.server_id
        WHERE sp.user_id = $1 AND sp.status <> 'left' AND s.status NOT IN ('finished', 'cancelled')
        ORDER BY s.created_at DESC LIMIT 1`,
      [userId]
    )
  ).rows[0];

  if (!row) return { state: 'idle', message: 'Not in matchmaking' };

  const status = {
    state: row.status,
    message: STATE_MESSAGES[row.status] || row.status,
    region: row.region,
    gameMode: row.game_mode,
    partyId: row.party_id,
    session: {
      sessionId: row.id,
      status: row.status,
      players: row.players,
      minPlayers: row.min_players,
      maxPlayers: row.max_players,
    },
  };

  // Connection details are only given once a real server is ready for the player.
  if (row.status === 'server_ready' || row.status === 'in_progress') {
    status.server = { name: row.server_name, address: row.address, port: row.port };
    status.joinToken = row.join_token;
  }
  return status;
}

// ---------------------------------------------------------------
// Public overview (player counts per region and mode)
// ---------------------------------------------------------------

async function getInfo() {
  const cfg = mmConfig.get();

  const queue = (await db.query("SELECT region, game_mode, count(*)::int AS n FROM matchmaking_queue WHERE status = 'queued' GROUP BY 1, 2")).rows;
  const sessions = (
    await db.query(
      `SELECT s.region, s.game_mode, s.status, count(DISTINCT s.id)::int AS sessions,
              count(sp.user_id) FILTER (WHERE sp.status <> 'left')::int AS players
         FROM game_sessions s LEFT JOIN session_players sp ON sp.session_id = s.id
        WHERE s.status NOT IN ('finished', 'cancelled')
        GROUP BY 1, 2, 3`
    )
  ).rows;
  const servers = (
    await db.query(
      `SELECT region, unnest(game_modes) AS game_mode, count(*)::int AS n
         FROM game_servers WHERE status = 'ready' AND last_heartbeat_at > now() - ($1 || ' seconds')::interval
        GROUP BY 1, 2`,
      [String(require('../config').gameServers.heartbeatTimeoutSeconds)]
    )
  ).rows;

  const entries = [];
  for (const region of cfg.regions) {
    for (const mode of Object.keys(cfg.gameModes)) {
      const q = queue.find((r) => r.region === region && r.game_mode === mode);
      const mine = sessions.filter((r) => r.region === region && r.game_mode === mode);
      entries.push({
        region,
        gameMode: mode,
        playersInQueue: q ? q.n : 0,
        playersInLobbies: mine.filter((r) => r.status !== 'in_progress').reduce((a, r) => a + r.players, 0),
        playersInMatches: mine.filter((r) => r.status === 'in_progress').reduce((a, r) => a + r.players, 0),
        activeMatches: mine.filter((r) => r.status === 'in_progress').reduce((a, r) => a + r.sessions, 0),
        serversReady: (servers.find((r) => r.region === region && r.game_mode === mode) || { n: 0 }).n,
      });
    }
  }

  return { regions: cfg.regions, gameModes: cfg.gameModes, status: entries };
}

module.exports = { enqueue, leave, getStatus, getInfo, touch };
