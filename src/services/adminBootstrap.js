'use strict';

const config = require('../config');
const db = require('../db/pool');
const logger = require('../utils/logger');

// If ADMIN_USERNAME is set, that account becomes an admin on startup.
// This is how the first admin is created without needing a SQL console.
async function ensureAdmin() {
  const username = config.admin.username;
  if (!username) return;

  const { rows } = await db.query('SELECT id, username, role FROM users WHERE lower(username) = lower($1)', [username]);
  const user = rows[0];

  if (!user) {
    logger.warn(`ADMIN_USERNAME is set to "${username}" but no such account exists yet. Register it, then redeploy/restart.`);
    return;
  }
  if (user.role === 'admin') {
    logger.info(`Account "${user.username}" is already an admin.`);
    return;
  }

  // Bumping token_version forces a fresh login so the new role is picked up.
  await db.query("UPDATE users SET role = 'admin', token_version = token_version + 1 WHERE id = $1", [user.id]);
  logger.info(`Account "${user.username}" was promoted to admin. Log in again to get a new token.`);
}

module.exports = { ensureAdmin };
