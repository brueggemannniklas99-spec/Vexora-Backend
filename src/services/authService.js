'use strict';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('../db/pool');
const { unauthorized, forbidden, conflict } = require('../utils/errors');

// Used to keep login timing similar whether or not the account exists.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer-password', config.auth.bcryptRounds);

const CONFLICT_MESSAGES = {
  users_username_lower_idx: 'That username is already taken',
  users_email_lower_idx: 'That email is already registered',
  player_profiles_display_name_lower_idx: 'That display name is already taken',
};

function signToken(user) {
  return jwt.sign(
    { sub: user.id, acc: user.account_id, tv: user.token_version },
    config.auth.jwtSecret,
    { algorithm: 'HS256', expiresIn: config.auth.jwtExpiresIn }
  );
}

function publicUser(row) {
  return {
    id: row.id,
    accountId: row.account_id,
    username: row.username,
    email: row.email,
    role: row.role,
    createdAt: row.created_at,
  };
}

async function register({ username, email, password, displayName }) {
  const passwordHash = await bcrypt.hash(password, config.auth.bcryptRounds);
  const startingVbucks = config.economy.startingVbucks;

  try {
    const user = await db.withTransaction(async (client) => {
      const created = (
        await client.query(
          `INSERT INTO users (username, email, password_hash)
           VALUES ($1, $2, $3)
           RETURNING *`,
          [username, email.toLowerCase(), passwordHash]
        )
      ).rows[0];

      await client.query('INSERT INTO player_profiles (user_id, display_name) VALUES ($1, $2)', [
        created.id,
        displayName || username,
      ]);

      await client.query('INSERT INTO wallets (user_id, vbucks) VALUES ($1, $2)', [created.id, startingVbucks]);

      if (startingVbucks > 0) {
        await client.query(
          `INSERT INTO wallet_transactions (user_id, amount, balance_after, reason)
           VALUES ($1, $2, $2, 'starting_balance')`,
          [created.id, startingVbucks]
        );
      }

      return created;
    });

    return { user: publicUser(user), token: signToken(user) };
  } catch (err) {
    if (err.code === '23505') {
      throw conflict(CONFLICT_MESSAGES[err.constraint] || 'Account already exists');
    }
    throw err;
  }
}

async function login({ identifier, password }) {
  const { rows } = await db.query(
    'SELECT * FROM users WHERE lower(username) = lower($1) OR lower(email) = lower($1) LIMIT 1',
    [identifier]
  );
  const user = rows[0];

  const passwordOk = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !passwordOk) {
    throw unauthorized('Invalid username or password');
  }

  if (user.banned) {
    throw forbidden(user.ban_reason ? `Account is banned: ${user.ban_reason}` : 'Account is banned');
  }

  await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id]);

  return { user: publicUser(user), token: signToken(user) };
}

// Increasing token_version invalidates every token issued before this moment.
async function logout(userId) {
  await db.query('UPDATE users SET token_version = token_version + 1 WHERE id = $1', [userId]);
}

module.exports = { register, login, logout, signToken, publicUser };
