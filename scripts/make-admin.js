'use strict';

// Usage: npm run make-admin -- <username>
// Promotes an existing account to the "admin" role.

const db = require('../src/db/pool');

async function main() {
  const username = process.argv[2];
  if (!username) {
    console.error('Usage: npm run make-admin -- <username>');
    process.exit(1);
  }

  const { rows } = await db.query(
    `UPDATE users
        SET role = 'admin', token_version = token_version + 1
      WHERE lower(username) = lower($1)
      RETURNING username, role`,
    [username]
  );

  if (rows.length === 0) {
    console.error(`No account named "${username}" found. Register it first via POST /api/auth/register.`);
    process.exitCode = 1;
  } else {
    console.log(`"${rows[0].username}" is now an admin. Log in again to get a fresh token.`);
  }
}

main()
  .catch((err) => {
    console.error('Failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => db.close());
