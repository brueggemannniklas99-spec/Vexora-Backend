'use strict';

// Loads and validates data/matchmaking.json (regions, game modes and timing).

const fs = require('fs');
const path = require('path');
const { z } = require('zod');

const FILE = path.join(__dirname, '..', '..', 'data', 'matchmaking.json');

const modeSchema = z
  .object({
    teamSize: z.number().int().min(1).max(16).default(1),
    minPlayers: z.number().int().min(1).max(200).default(1),
    maxPlayers: z.number().int().min(1).max(200).default(100),
    startAfterSeconds: z.number().int().min(0).max(3600).default(30),
  })
  .refine((m) => m.maxPlayers >= m.minPlayers, 'maxPlayers must be at least minPlayers')
  .refine((m) => m.maxPlayers >= m.teamSize, 'maxPlayers must be at least teamSize');

const schema = z.object({
  regions: z.array(z.string().regex(/^[A-Z0-9_-]{2,10}$/, 'Regions must be upper case, e.g. "EU"')).min(1),
  gameModes: z
    .record(z.string().regex(/^[a-z0-9_-]{2,30}$/, 'Mode names must be lower case, e.g. "solo"'), modeSchema)
    .refine((m) => Object.keys(m).length > 0, 'Define at least one game mode'),
  queueTimeoutSeconds: z.number().int().min(10).default(600),
  disconnectGraceSeconds: z.number().int().min(5).default(30),
  serverWaitSeconds: z.number().int().min(5).default(120),
  serverStartTimeoutSeconds: z.number().int().min(10).default(180),
  maxMatchMinutes: z.number().int().min(5).default(120),
  tickSeconds: z.number().int().min(1).max(30).default(2),
});

let cached = null;

function load() {
  let raw;
  try {
    raw = fs.readFileSync(FILE, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read data/matchmaking.json: ${err.message}`);
  }

  let json;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    throw new Error(`data/matchmaking.json is not valid JSON: ${err.message}`);
  }

  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`);
    throw new Error(`data/matchmaking.json has invalid content:\n${lines.join('\n')}`);
  }
  return parsed.data;
}

function get() {
  if (!cached) cached = load();
  return cached;
}

module.exports = { get, load };
