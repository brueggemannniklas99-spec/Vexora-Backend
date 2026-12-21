'use strict';

require('dotenv').config();

const { z } = require('zod');

const boolean = z
  .enum(['true', 'false'])
  .transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3551),
  HOST: z.string().default('0.0.0.0'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: boolean.default('false'),
  AUTO_MIGRATE: boolean.default('false'),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_EXPIRES_IN: z.string().default('12h'),
  BCRYPT_ROUNDS: z.coerce.number().int().min(8).max(15).default(12),

  SERVER_HEARTBEAT_TIMEOUT_SECONDS: z.coerce.number().int().min(5).default(30),
  SESSION_IDLE_TIMEOUT_MINUTES: z.coerce.number().int().min(1).default(15),
  GAMESERVER_REGISTRATION_KEY: z.string().min(8, 'GAMESERVER_REGISTRATION_KEY must be at least 8 characters'),

  STARTING_VBUCKS: z.coerce.number().int().min(0).default(0),

  ADMIN_USERNAME: z.string().trim().optional(),
});

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const problems = parsed.error.issues
    .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('\n');
  console.error(`Invalid environment configuration:\n${problems}\n`);
  console.error('Copy .env.example to .env and fix the values listed above.');
  process.exit(1);
}

const env = parsed.data;

module.exports = Object.freeze({
  env: env.NODE_ENV,
  isProduction: env.NODE_ENV === 'production',
  server: { port: env.PORT, host: env.HOST },
  db: { url: env.DATABASE_URL, ssl: env.DATABASE_SSL, autoMigrate: env.AUTO_MIGRATE },
  auth: {
    jwtSecret: env.JWT_SECRET,
    jwtExpiresIn: env.JWT_EXPIRES_IN,
    bcryptRounds: env.BCRYPT_ROUNDS,
  },
  gameServers: {
    heartbeatTimeoutSeconds: env.SERVER_HEARTBEAT_TIMEOUT_SECONDS,
    sessionIdleTimeoutMinutes: env.SESSION_IDLE_TIMEOUT_MINUTES,
    registrationKey: env.GAMESERVER_REGISTRATION_KEY,
  },
  economy: { startingVbucks: env.STARTING_VBUCKS },
  admin: { username: env.ADMIN_USERNAME || '' },
});
