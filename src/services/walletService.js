'use strict';

const { notFound, insufficientFunds } = require('../utils/errors');

// All functions here take a pg client that is already inside a transaction.

// Locks the wallet row until the transaction ends and returns the current balance.
async function lockWallet(client, userId) {
  const { rows } = await client.query('SELECT vbucks FROM wallets WHERE user_id = $1 FOR UPDATE', [userId]);
  if (!rows[0]) throw notFound('Wallet not found');
  return rows[0].vbucks;
}

// Adds (positive) or removes (negative) V-Bucks and logs the transaction. Returns the new balance.
async function applyDelta(client, userId, amount, { reason, referenceType = null, referenceId = null, createdBy = null }) {
  const current = await lockWallet(client, userId);
  const next = current + amount;
  if (next < 0) throw insufficientFunds(`Not enough V-Bucks (have ${current}, need ${-amount})`);

  await client.query('UPDATE wallets SET vbucks = $2 WHERE user_id = $1', [userId, next]);
  await client.query(
    `INSERT INTO wallet_transactions (user_id, amount, balance_after, reason, reference_type, reference_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [userId, amount, next, reason, referenceType, referenceId, createdBy]
  );
  return next;
}

module.exports = { lockWallet, applyDelta };
