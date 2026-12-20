'use strict';

const { z } = require('zod');
const matchmaking = require('../services/matchmakingService');
const parties = require('../services/partyService');

const queueSchema = z.object({
  region: z.string().trim().toUpperCase().min(2).max(10),
  gameMode: z.string().trim().toLowerCase().min(2).max(30),
});

const partyIdParam = z.object({ partyId: z.string().uuid() });
const kickSchema = z.object({ accountId: z.string().trim().min(1).max(64) });

async function info(req, res) {
  res.json(await matchmaking.getInfo());
}

async function enqueue(req, res) {
  const input = queueSchema.parse(req.body);
  res.status(201).json(await matchmaking.enqueue(req.user.id, input));
}

async function leave(req, res) {
  res.json(await matchmaking.leave(req.user.id));
}

async function status(req, res) {
  res.json(await matchmaking.getStatus(req.user.id, { touchPlayer: true }));
}

async function myParty(req, res) {
  res.json({ party: await parties.getMyParty(req.user.id) });
}

async function createParty(req, res) {
  res.status(201).json(await parties.createParty(req.user.id));
}

async function joinParty(req, res) {
  const { partyId } = partyIdParam.parse(req.params);
  res.json(await parties.joinParty(req.user.id, partyId));
}

async function leaveParty(req, res) {
  res.json(await parties.leaveParty(req.user.id));
}

async function kickMember(req, res) {
  const { accountId } = kickSchema.parse(req.body);
  res.json(await parties.kickMember(req.user.id, accountId));
}

module.exports = { info, enqueue, leave, status, myParty, createParty, joinParty, leaveParty, kickMember };
