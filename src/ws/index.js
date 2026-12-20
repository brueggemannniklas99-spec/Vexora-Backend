'use strict';

// WebSocket endpoint for live matchmaking updates: ws(s)://HOST/ws
//
// Client -> server (JSON):
//   {"type":"auth","token":"<JWT>"}   must be the first message (within 10 seconds)
//   {"type":"status"}                 ask for the current status
//   {"type":"ping"}                   answered with {"type":"pong"}
// Server -> client:
//   {"type":"auth.ok","accountId":"..."}
//   {"type":"matchmaking.status", ...status}   sent after auth and whenever the status changes
//   {"type":"error","message":"..."}

const { WebSocketServer } = require('ws');
const bus = require('../utils/events');
const logger = require('../utils/logger');
const { verifyAccessToken } = require('../middleware/auth');
const matchmaking = require('../services/matchmakingService');

const AUTH_TIMEOUT_MS = 10 * 1000;
const PING_INTERVAL_MS = 15 * 1000;
const TOUCH_INTERVAL_MS = 10 * 1000;

function send(ws, payload) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
}

function attachWebSocket(httpServer) {
  const wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: 4 * 1024 });
  const socketsByUser = new Map(); // userId -> Set of sockets

  function register(ws, userId) {
    if (!socketsByUser.has(userId)) socketsByUser.set(userId, new Set());
    socketsByUser.get(userId).add(ws);
  }

  function unregister(ws) {
    if (!ws.userId) return;
    const set = socketsByUser.get(ws.userId);
    if (set) {
      set.delete(ws);
      if (set.size === 0) socketsByUser.delete(ws.userId);
    }
  }

  async function pushStatus(userId) {
    const sockets = socketsByUser.get(userId);
    if (!sockets || sockets.size === 0) return;
    try {
      const status = await matchmaking.getStatus(userId);
      for (const ws of sockets) send(ws, { type: 'matchmaking.status', ...status });
    } catch (err) {
      logger.error('WebSocket status push failed:', err.message);
    }
  }

  const onPlayerUpdate = (userId) => {
    pushStatus(userId);
  };
  bus.on('player:update', onPlayerUpdate);

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.userId = null;
    ws.messageCount = 0;

    const authTimer = setTimeout(() => {
      if (!ws.userId) ws.close(4001, 'Authentication timeout');
    }, AUTH_TIMEOUT_MS);

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', async (raw) => {
      ws.messageCount += 1;
      if (ws.messageCount > 200 && ws.messageCount / Math.max(1, (Date.now() - ws.connectedAt) / 1000) > 20) {
        ws.close(4008, 'Too many messages');
        return;
      }

      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch (err) {
        send(ws, { type: 'error', message: 'Messages must be JSON' });
        return;
      }

      try {
        if (msg.type === 'auth') {
          if (ws.userId) return;
          const user = await verifyAccessToken(String(msg.token || ''));
          ws.userId = user.id;
          clearTimeout(authTimer);
          register(ws, user.id);
          send(ws, { type: 'auth.ok', accountId: user.accountId });
          await matchmaking.touch(user.id);
          await pushStatus(user.id);
          return;
        }

        if (!ws.userId) {
          send(ws, { type: 'error', message: 'Send {"type":"auth","token":"..."} first' });
          return;
        }

        if (msg.type === 'ping') {
          send(ws, { type: 'pong' });
          await matchmaking.touch(ws.userId);
        } else if (msg.type === 'status') {
          await matchmaking.touch(ws.userId);
          await pushStatus(ws.userId);
        } else {
          send(ws, { type: 'error', message: `Unknown message type "${msg.type}"` });
        }
      } catch (err) {
        if (err.status === 401 || err.status === 403) {
          send(ws, { type: 'error', message: err.message });
          ws.close(4003, 'Not authorized');
        } else {
          logger.error('WebSocket message failed:', err.message);
          send(ws, { type: 'error', message: 'Internal error' });
        }
      }
    });

    ws.connectedAt = Date.now();
    ws.on('close', () => {
      clearTimeout(authTimer);
      unregister(ws);
    });
    ws.on('error', (err) => logger.warn('WebSocket error:', err.message));
  });

  // Drop sockets that stopped answering pings.
  const pingTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, PING_INTERVAL_MS);

  // Connected players count as present for the matchmaker.
  const touchTimer = setInterval(() => {
    const ids = [...socketsByUser.keys()];
    if (ids.length) matchmaking.touch(ids).catch((err) => logger.error('Presence update failed:', err.message));
  }, TOUCH_INTERVAL_MS);

  pingTimer.unref();
  touchTimer.unref();

  function close() {
    clearInterval(pingTimer);
    clearInterval(touchTimer);
    bus.off('player:update', onPlayerUpdate);
    for (const ws of wss.clients) ws.close(1001, 'Server shutting down');
    wss.close();
  }

  return { wss, close };
}

module.exports = { attachWebSocket };
