'use strict';

const db = require('../db/pool');
const bus = require('../utils/events');

// Every operation that changes queue entries, sessions or server assignment runs under this
// one lock, so the matchmaker tick, joining/leaving and game server callbacks never interleave.
const MATCHMAKING_LOCK_ID = 727274003;

// fn(client, notify) runs in a transaction. Add user ids to `notify`; after COMMIT every
// listed player gets a status update (WebSocket push).
async function withMatchmakingLock(fn) {
  const notify = new Set();
  const result = await db.withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [MATCHMAKING_LOCK_ID]);
    return fn(client, notify);
  });
  for (const userId of notify) bus.emit('player:update', userId);
  return result;
}

module.exports = { withMatchmakingLock };
