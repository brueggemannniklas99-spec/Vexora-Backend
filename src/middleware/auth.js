'use strict';

const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('../db/pool');
const { unauthorized, forbidden } = require('../utils/errors');

// Requires "Authorization: Bearer <token>". Sets req.user on success.
// The user is re-read from the database on every request so bans, role changes
// and logouts take effect immediately.
async function authenticate(req, res, next) {
  try {
    const [scheme, token] = (req.headers.authorization || '').split(' ');
    if (scheme !== 'Bearer' || !token) {
      throw unauthorized('Missing bearer token');
    }

    let payload;
    try {
      payload = jwt.verify(token, config.auth.jwtSecret, { algorithms: ['HS256'] });
    } catch (err) {
      throw unauthorized('Invalid or expired token');
    }

    const { rows } = await db.query(
      `SELECT id, account_id, username, email, role, banned, ban_reason, token_version
         FROM users WHERE id = $1`,
      [payload.sub]
    );
    const user = rows[0];

    if (!user || user.token_version !== payload.tv) {
      throw unauthorized('Session is no longer valid, please log in again');
    }
    if (user.banned) {
      throw forbidden('Account is banned');
    }

    req.user = {
      id: user.id,
      accountId: user.account_id,
      username: user.username,
      email: user.email,
      role: user.role,
    };
    next();
  } catch (err) {
    next(err);
  }
}

// Like authenticate, but requests without any Authorization header are allowed through (req.user stays unset).
// A header that is present but invalid is still rejected.
function optionalAuthenticate(req, res, next) {
  if (!req.headers.authorization) return next();
  return authenticate(req, res, next);
}

// Use after authenticate: requireRole('admin') or requireRole('admin', 'moderator').
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(unauthorized());
    if (!roles.includes(req.user.role)) return next(forbidden('Insufficient permissions'));
    return next();
  };
}

module.exports = { authenticate, optionalAuthenticate, requireRole, requireAdmin: requireRole('admin') };
