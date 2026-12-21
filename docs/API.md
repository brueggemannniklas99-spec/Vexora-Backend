# Vexora backend: matchmaking and game server API

## Player flow
1. `POST /api/auth/login` returns a JWT. Send it as `Authorization: Bearer <token>`.
2. Optional: connect to `ws(s)://HOST/ws` and send `{"type":"auth","token":"<JWT>"}`. Status changes are then pushed live.
3. `POST /api/matchmaking/queue` with `{"region":"EU","gameMode":"solo"}`.
4. `GET /api/matchmaking/status` (or WebSocket) shows the state. Keep polling or stay connected: a player who sends
   no sign of life for `disconnectGraceSeconds` is removed from the queue.
5. When `state` is `server_ready`, the status contains `server.address`, `server.port` and `joinToken`. Connect to that server.
6. `DELETE /api/matchmaking/queue` leaves the queue or lobby (not possible once the match runs).

States: `idle`, `queued`, `waiting_for_players`, `matchmaking` (waiting for a game server), `session_created`,
`server_starting`, `server_ready`, `in_progress`.

Parties: `POST /api/parties` (create), `POST /api/parties/:partyId/join`, `GET /api/parties/me`,
`POST /api/parties/kick` `{"accountId":"..."}`, `POST /api/parties/leave`. Only the leader can queue; the party id is the invite code.

## Profile and locker
`GET /api/profile` returns the profile, wallet and current loadout. Update the display name with
`PATCH /api/profile` and `{"displayName":"Name"}`. Equip or clear one owned cosmetic using
`PATCH /api/profile/loadout` and `{"slot":"character","cosmeticId":"CID_..."}`. Supported slots are
`character`, `backpack`, `pickaxe`, `glider`, `wrap` and `emote`; send `cosmeticId: null` to clear a slot.
Emotes use an optional zero-based `index` from 0 to 5, for example
`{"slot":"emote","index":0,"cosmeticId":"EID_..."}`.
Change the account password with `POST /api/auth/password` and
`{"currentPassword":"...","newPassword":"..."}`. The response includes a new JWT; all older tokens are revoked.

`GET /api/inventory` lists the locker. Update locker flags with
`PATCH /api/inventory/:cosmeticId` and either `{"favorite":true}` or `{"seen":true}`.

## Game server flow (dedicated server -> backend)
All routes except `register` use `Authorization: Bearer <serverToken>`.

| Step | Request | Notes |
|---|---|---|
| Register | `POST /api/gameservers/register` with header `X-Registration-Key: <GAMESERVER_REGISTRATION_KEY>` and body `{"name","address","port","region","gameModes":["solo"],"buildVersion"}` | Returns `serverId` and `serverToken` (shown once). Registering the same address and port again counts as a restart. |
| Ready | `POST /api/gameservers/:serverId/ready` | Server can now receive a match. |
| Heartbeat | `POST /api/gameservers/:serverId/heartbeat` every few seconds | Response contains `session` when a match was assigned. No heartbeat for `SERVER_HEARTBEAT_TIMEOUT_SECONDS` means offline. If `action` is `call_ready`, call `/ready` again. |
| Loading | `POST .../sessions/:sessionId/state` `{"status":"server_starting"}` then `{"status":"server_ready"}` | Players only get the address after `server_ready`. |
| Verify | `POST .../verify-player` `{"accountId","joinToken"}` | Call when a client connects. 403 means: reject the player. |
| Events | `POST .../sessions/:sessionId/players` `{"accountId","event":"connected"|"disconnected"|"left"}` | |
| Start | `POST .../sessions/:sessionId/state` `{"status":"in_progress"}` | |
| Finish | `POST .../sessions/:sessionId/finish` `{"durationSeconds":600,"results":[{"accountId","placement","kills","won"}]}` | Writes match history; the server becomes `ready` again. |
| Shutdown | `POST /api/gameservers/:serverId/shutdown` | |

Test without a real server: `node scripts/fake-gameserver.js <backendUrl> <registrationKey> EU solo 20`.
