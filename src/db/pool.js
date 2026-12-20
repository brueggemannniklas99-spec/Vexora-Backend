'use strict';

const { Pool, types } = require('pg');
const config = require('../config');
const logger = require('../utils/logger');

// Return BIGINT (e.g. V-Bucks balances) as JS numbers instead of strings.
// Safe as long as values stay below Number.MAX_SAFE_INTEGER.
types.setTypeParser(20, (value) => parseInt(value, 10));

const pool = new Pool({
  connectionString: config.db.url,
  ssl: config.db.ssl ? { rejectUnauthorized: false } : false,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

pool.on('error', (err) => {
  logger.error('Unexpected PostgreSQL pool error:', err);
});

function query(text, params) {
  return pool.query(text, params);
}

// Runs fn(client) inside a transaction. Commits on success, rolls back on any error.
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr) {
      logger.error('Rollback failed:', rollbackErr);
    }
    throw err;
  } finally {
    client.release();
  }
}

async function close() {
  await pool.end();
}

module.exports = { pool, query, withTransaction, close };
