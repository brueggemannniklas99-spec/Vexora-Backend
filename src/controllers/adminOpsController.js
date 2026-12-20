'use strict';

const { z } = require('zod');
const ops = require('../services/opsService');

const idParam = z.object({ id: z.string().uuid() });

const listSessionsQuery = z.object({
  status: z
    .enum(['active', 'all', 'waiting_for_players', 'matchmaking', 'session_created', 'server_starting', 'server_ready', 'in_progress', 'finished', 'cancelled'])
    .default('active'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const serverPatch = z.object({ status: z.enum(['draining', 'offline']) });
const cancelBody = z.object({ requeue: z.boolean().default(false) });

async function listServers(req, res) {
  res.json({ servers: await ops.listServers() });
}

async function updateServer(req, res) {
  const { id } = idParam.parse(req.params);
  const { status } = serverPatch.parse(req.body);
  res.json(await ops.updateServer(id, status));
}

async function deleteServer(req, res) {
  const { id } = idParam.parse(req.params);
  res.json(await ops.deleteServer(id));
}

async function listSessions(req, res) {
  res.json({ sessions: await ops.listSessions(listSessionsQuery.parse(req.query)) });
}

async function getSession(req, res) {
  const { id } = idParam.parse(req.params);
  res.json(await ops.getSession(id));
}

async function cancelSession(req, res) {
  const { id } = idParam.parse(req.params);
  const { requeue } = cancelBody.parse(req.body || {});
  res.json(await ops.cancelSession(id, { requeue }));
}

async function queue(req, res) {
  res.json(await ops.queueOverview());
}

module.exports = { listServers, updateServer, deleteServer, listSessions, getSession, cancelSession, queue };
