'use strict';

// Development tool: pretends to be a dedicated game server so you can test matchmaking
// without a real Fortnite server. It registers, sends heartbeats and plays through the
// session states. It is NOT part of the backend itself.
//
// Usage:
//   node scripts/fake-gameserver.js <backendUrl> <registrationKey> [region] [modes] [matchSeconds]
// Example:
//   node scripts/fake-gameserver.js http://localhost:3551 myKey EU solo,duos 20

const base = (process.argv[2] || 'http://localhost:3551').replace(/\/$/, '');
const registrationKey = process.argv[3];
const region = (process.argv[4] || 'EU').toUpperCase();
const modes = (process.argv[5] || 'solo,duos,squads').split(',');
const matchSeconds = parseInt(process.argv[6] || '20', 10);
const port = 7777 + Math.floor(Math.random() * 1000);

if (!registrationKey) {
  console.error('Usage: node scripts/fake-gameserver.js <backendUrl> <registrationKey> [region] [modes] [matchSeconds]');
  process.exit(1);
}

let serverId;
let token;
let busy = null; // session id currently handled

async function api(path, body, auth = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) headers.Authorization = `Bearer ${token}`;
  else headers['X-Registration-Key'] = registrationKey;
  const res = await fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body || {}) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function playSession(session) {
  const sid = session.sessionId;
  log(`Got session ${sid} (${session.gameMode}, ${session.players.length} players)`);
  const state = (status) => api(`/api/gameservers/${serverId}/sessions/${sid}/state`, { status });

  if (session.status === 'session_created') await state('server_starting');
  await sleep(1500); // pretend to load the map
  await state('server_ready');
  log('Server ready, waiting for players ...');

  await sleep(2000);
  for (const p of session.players) {
    await api(`/api/gameservers/${serverId}/sessions/${sid}/players`, { accountId: p.accountId, event: 'connected' });
  }
  await state('in_progress');
  log(`Match running for ${matchSeconds}s ...`);
  await sleep(matchSeconds * 1000);

  const results = session.players.map((p, i) => ({ accountId: p.accountId, placement: i + 1, kills: Math.floor(Math.random() * 5), won: i === 0 }));
  const out = await api(`/api/gameservers/${serverId}/sessions/${sid}/finish`, { durationSeconds: matchSeconds, results });
  log('Match finished:', JSON.stringify(out));
}

async function main() {
  const reg = await api('/api/gameservers/register', { name: `fake-${port}`, address: '127.0.0.1', port, region, gameModes: modes, buildVersion: '22.00-dev' }, false);
  serverId = reg.serverId;
  token = reg.serverToken;
  log(`Registered as ${serverId}`);
  await api(`/api/gameservers/${serverId}/ready`);
  log('Marked ready');

  for (;;) {
    try {
      const hb = await api(`/api/gameservers/${serverId}/heartbeat`);
      if (hb.action === 'call_ready') await api(`/api/gameservers/${serverId}/ready`);
      if (hb.session && !busy && ['session_created', 'server_starting'].includes(hb.session.status)) {
        busy = hb.session.sessionId;
        playSession(hb.session)
          .catch((e) => log('Session error:', e.message))
          .finally(() => {
            busy = null;
          });
      }
    } catch (e) {
      log('Heartbeat error:', e.message);
    }
    await sleep(2000);
  }
}

process.on('SIGINT', async () => {
  try {
    await api(`/api/gameservers/${serverId}/shutdown`);
  } catch (e) {
    /* ignore */
  }
  process.exit(0);
});

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
