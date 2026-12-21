'use strict';

const { z } = require('zod');
const gameServers = require('../services/gameServerService');

const registerSchema = z.object({
  name: z.string().trim().min(1).max(60),
  address: z.string().trim().min(1).max(255).regex(/^[A-Za-z0-9.:_-]+$/, 'Invalid address'),
  port: z.number().int().min(1).max(65535),
  region: z.string().trim().toUpperCase().min(2).max(10),
  gameModes: z.array(z.string().trim().toLowerCase().min(2).max(30)).min(1).max(20),
  buildVersion: z.string().trim().max(60).optional(),
});

const sessionParams = z.object({ sessionId: z.string().uuid() });
const stateSchema = z.object({ status: z.enum(['server_starting', 'server_ready', 'in_progress']) });
const playerEventSchema = z.object({
  accountId: z.string().trim().min(1).max(64),
  event: z.enum(['connected', 'disconnected', 'left']),
});
const verifySchema = z.object({
  accountId: z.string().trim().min(1).max(64),
  joinToken: z.string().trim().min(1).max(100),
});
const finishSchema = z.object({
  durationSeconds: z.number().int().min(0).max(86400).optional(),
  results: z
    .array(
      z.object({
        accountId: z.string().trim().min(1).max(64),
        placement: z.number().int().min(1).max(500).optional(),
        kills: z.number().int().min(0).max(1000).optional(),
        won: z.boolean().optional(),
      })
    )
    .max(200)
    .default([]),
}).superRefine((value, ctx) => {
  const accountIds = new Set();
  value.results.forEach((result, index) => {
    if (accountIds.has(result.accountId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['results', index, 'accountId'],
        message: 'Each accountId may appear only once',
      });
    }
    accountIds.add(result.accountId);
  });
});

async function register(req, res) {
  const key = req.headers['x-registration-key'];
  const input = registerSchema.parse(req.body);
  res.status(201).json(await gameServers.register(typeof key === 'string' ? key : '', input));
}

async function ready(req, res) {
  res.json(await gameServers.markReady(req.gameServer.id));
}

async function heartbeat(req, res) {
  res.json(await gameServers.heartbeat(req.gameServer.id));
}

async function shutdown(req, res) {
  res.json(await gameServers.shutdown(req.gameServer.id));
}

async function setState(req, res) {
  const { sessionId } = sessionParams.parse(req.params);
  const { status } = stateSchema.parse(req.body);
  res.json(await gameServers.setSessionState(req.gameServer.id, sessionId, status));
}

async function playerEvent(req, res) {
  const { sessionId } = sessionParams.parse(req.params);
  const { accountId, event } = playerEventSchema.parse(req.body);
  res.json(await gameServers.playerEvent(req.gameServer.id, sessionId, accountId, event));
}

async function finish(req, res) {
  const { sessionId } = sessionParams.parse(req.params);
  const input = finishSchema.parse(req.body);
  res.json(await gameServers.finish(req.gameServer.id, sessionId, input));
}

async function verifyPlayer(req, res) {
  const { accountId, joinToken } = verifySchema.parse(req.body);
  res.json(await gameServers.verifyPlayer(req.gameServer.id, accountId, joinToken));
}

module.exports = { register, ready, heartbeat, shutdown, setState, playerEvent, finish, verifyPlayer };
