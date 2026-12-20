'use strict';

const db = require('../db/pool');
const { withMatchmakingLock } = require('./matchmakingLock');
const { badRequest, conflict, notFound, forbidden } = require('../utils/errors');

const ACTIVE_SQL = `
  SELECT user_id FROM matchmaking_queue WHERE user_id = ANY($1::uuid[]) AND status = 'queued'
  UNION
  SELECT sp.user_id FROM session_players sp JOIN game_sessions s ON s.id = sp.session_id
   WHERE sp.user_id = ANY($1::uuid[]) AND sp.status <> 'left' AND s.status NOT IN ('finished', 'cancelled')`;

async function getPartyOf(clientOrDb, userId) {
  const { rows } = await clientOrDb.query(
    `SELECT p.id, p.leader_id, p.max_size, p.created_at
       FROM party_members pm JOIN parties p ON p.id = pm.party_id
      WHERE pm.user_id = $1`,
    [userId]
  );
  return rows[0] || null;
}

async function describe(clientOrDb, party) {
  const members = await clientOrDb.query(
    `SELECT u.id, u.account_id, p.display_name, pm.joined_at
       FROM party_members pm
       JOIN users u ON u.id = pm.user_id
       JOIN player_profiles p ON p.user_id = pm.user_id
      WHERE pm.party_id = $1 ORDER BY pm.joined_at, u.id`,
    [party.id]
  );
  const queued = await clientOrDb.query(
    "SELECT 1 FROM matchmaking_queue WHERE party_id = $1 AND status IN ('queued', 'matched') AND resolved_at IS NULL LIMIT 1",
    [party.id]
  );
  const leader = members.rows.find((m) => m.id === party.leader_id);
  return {
    partyId: party.id,
    maxSize: party.max_size,
    leaderAccountId: leader ? leader.account_id : null,
    inMatchmaking: queued.rowCount > 0,
    members: members.rows.map((m) => ({
      accountId: m.account_id,
      displayName: m.display_name,
      isLeader: m.id === party.leader_id,
    })),
  };
}

async function getMyParty(userId) {
  const party = await getPartyOf(db, userId);
  return party ? describe(db, party) : null;
}

async function createParty(userId) {
  return withMatchmakingLock(async (client) => {
    if (await getPartyOf(client, userId)) throw conflict('You are already in a party');
    if ((await client.query(ACTIVE_SQL, [[userId]])).rowCount > 0) throw conflict('You are in matchmaking or a match');

    const party = (await client.query('INSERT INTO parties (leader_id) VALUES ($1) RETURNING id, leader_id, max_size, created_at', [userId]))
      .rows[0];
    await client.query('INSERT INTO party_members (party_id, user_id) VALUES ($1, $2)', [party.id, userId]);
    return describe(client, party);
  });
}

// The party id works like an invite code: whoever knows it can join.
async function joinParty(userId, partyId) {
  return withMatchmakingLock(async (client) => {
    if (await getPartyOf(client, userId)) throw conflict('You are already in a party');
    if ((await client.query(ACTIVE_SQL, [[userId]])).rowCount > 0) throw conflict('You are in matchmaking or a match');

    const party = (await client.query('SELECT id, leader_id, max_size, created_at FROM parties WHERE id = $1 FOR UPDATE', [partyId])).rows[0];
    if (!party) throw notFound('Party not found');

    const info = await describe(client, party);
    if (info.inMatchmaking) throw conflict('The party is currently in matchmaking');
    if (info.members.length >= party.max_size) throw conflict('The party is full');

    await client.query('INSERT INTO party_members (party_id, user_id) VALUES ($1, $2)', [partyId, userId]);
    return describe(client, party);
  });
}

// Removes `userId` from their party (also used for kicking). Hands leadership on or deletes an empty party.
async function removeMember(client, notify, party, userId) {
  // A queued member leaves the queue together with the party.
  await client.query(
    "UPDATE matchmaking_queue SET status = 'cancelled', resolved_at = now() WHERE user_id = $1 AND status IN ('queued', 'matched') AND resolved_at IS NULL",
    [userId]
  );
  await client.query(
    `UPDATE session_players sp SET status = 'left', left_at = now()
       FROM game_sessions s
      WHERE sp.session_id = s.id AND sp.user_id = $1 AND sp.status <> 'left'
        AND s.status IN ('waiting_for_players', 'matchmaking')`,
    [userId]
  );
  await client.query('DELETE FROM party_members WHERE party_id = $1 AND user_id = $2', [party.id, userId]);
  notify.add(userId);

  const left = await client.query('SELECT user_id FROM party_members WHERE party_id = $1 ORDER BY joined_at, user_id', [party.id]);
  if (left.rowCount === 0) {
    await client.query('DELETE FROM parties WHERE id = $1', [party.id]);
  } else if (party.leader_id === userId) {
    await client.query('UPDATE parties SET leader_id = $2 WHERE id = $1', [party.id, left.rows[0].user_id]);
  }
}

async function leaveParty(userId) {
  return withMatchmakingLock(async (client, notify) => {
    const party = await getPartyOf(client, userId);
    if (!party) throw notFound('You are not in a party');
    await removeMember(client, notify, party, userId);
    return { left: true };
  });
}

async function kickMember(leaderId, accountId) {
  return withMatchmakingLock(async (client, notify) => {
    const party = await getPartyOf(client, leaderId);
    if (!party) throw notFound('You are not in a party');
    if (party.leader_id !== leaderId) throw forbidden('Only the party leader can kick members');

    const target = (
      await client.query(
        `SELECT u.id FROM party_members pm JOIN users u ON u.id = pm.user_id
          WHERE pm.party_id = $1 AND u.account_id = $2`,
        [party.id, accountId]
      )
    ).rows[0];
    if (!target) throw notFound('That player is not in your party');
    if (target.id === leaderId) throw badRequest('Use "leave" to leave your own party');

    await removeMember(client, notify, party, target.id);
    return describe(client, party);
  });
}

module.exports = { getMyParty, createParty, joinParty, leaveParty, kickMember, getPartyOf, describe, ACTIVE_SQL };
