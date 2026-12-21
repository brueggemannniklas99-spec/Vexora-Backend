# PROJECT VEXORA

Node.js and Express backend for account authentication, profiles, V-Bucks, the cosmetic shop, inventory, parties, matchmaking, and game-server sessions. A Windows Electron launcher is in `launcher/`.

## Backend requirements

- Node.js 22 or newer
- PostgreSQL

## Local setup

```powershell
npm ci
Copy-Item .env.example .env
```

Set the values in `.env` for a **local development database**. Keep `.env` private; it is excluded by `.gitignore`. Apply the schema to that development database, then start the API:

```powershell
npm run migrate
npm start
```

The API listens on `http://localhost:3551` by default. Check `GET /health`. Run the available tests with `npm test`.

## Render Web Service

Connect the repository to Render as a Node web service with the repository root as the Root Directory:

| Render setting | Value |
|---|---|
| Build Command | `npm ci` |
| Start Command | `npm start` |
| Health Check Path | `/health` |

Configure these environment variables in the Render dashboard. Put secret values there rather than in GitHub:

- `NODE_ENV=production`
- `DATABASE_URL` set to the database URL for the backend service
- `DATABASE_SSL=true` when the selected PostgreSQL connection requires TLS
- `AUTO_MIGRATE=false`
- `JWT_SECRET` set to a unique random value of at least 32 characters
- `GAMESERVER_REGISTRATION_KEY` set to a separate random value of at least 8 characters

Render supplies `PORT`; the server binds to `0.0.0.0` by default. For a Render PostgreSQL database in the same region, use its internal connection URL in the Render service environment. The backend currently has no build step. Do not put database URLs, tokens, private keys, or `.env` files in GitHub.

The current database schema was applied separately. The service defaults to manual migrations. `npm run migrate` is an explicit command and must only be run with the intended database configured.

## Windows launcher

The launcher is a separate Electron app and is not the Render service. See [`launcher/README.md`](launcher/README.md) for running it and building its Windows installer. Set the launcher backend URL to the deployed service's public `https://…onrender.com` address.

## API

See [`docs/API.md`](docs/API.md) for player, launcher, matchmaking, party, and game-server request flows.
