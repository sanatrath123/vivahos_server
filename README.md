# VivahOS Server

Run these commands from the server repository using Node.js 24.12 or a later 24.x release and its bundled npm.

1. Run `npm ci`.
2. Populate your local environment using the variable names in `.env.example`. Keep the connection URLs in your local `.env` or process environment.
3. Run `npm run dev` to compile and listen at `http://localhost:3000` in development. Use Ctrl+C to stop the server.

| Variable | Accepted values |
| --- | --- |
| `NODE_ENV` | `development`, `test`, or `production` |
| `PORT` | A whole number from 1 through 65535 |
| `MONGODB_URI` | Required `mongodb+srv://` or `mongodb://` connection URI. The server explicitly selects the `VivahOS` application database. |
| `REDIS_URL` | Required `rediss://` or `redis://` connection URL. Use the scheme for your Redis Cloud endpoint. |
| `FRONTEND_ORIGIN` | Exact HTTP(S) browser origin with no trailing slash. Set it for browser sign-in and onboarding invite URLs. Required as HTTPS in production. |
| `GOOGLE_CLIENT_ID` | Required OAuth web client ID. Use the same client ID configured by the frontend Google sign-in flow. |
| `SESSION_SECRET` | Required random signing secret of at least 32 bytes. Generate it locally, for example with `openssl rand -hex 32`. |
| `SESSION_COOKIE_DOMAIN` | Shared parent domain of the frontend and API, such as `.example.test`. Required in production. Leave blank for a host-only cookie in a non-production HTTPS fixture. |

`GET /api/v1/health` returns 200 when both services respond to a ping and 503 while either service is unavailable, including during initial connection. The HTTP listener stays up while the clients reconnect.

For local browser sign-in, run the server with `NODE_ENV=development` and `FRONTEND_ORIGIN=http://localhost:5173`. Open the frontend at that exact origin and point it at `http://localhost:3000`. Auth requests over HTTP need the configured `Origin` header and a loopback connection. The local session cookie is host-only, `HttpOnly`, and `SameSite=Lax`.

Production sign-in requires HTTPS and a shared frontend/API parent domain. Use the approved HTTPS reverse proxy. It must overwrite `X-Forwarded-Proto` with the request scheme and forward the actual client IP. Set `NODE_ENV=production` and `FRONTEND_ORIGIN` to the exact HTTPS browser origin. The production session cookie uses `Secure`. The direct loopback URL remains available for health checks.

The session and revocation index use multi-key Redis scripts. Use the configured Redis endpoint with support for the two-key operations on `sess:*` and `user_sessions:*`.

`npm run typecheck` checks TypeScript without emitting files. `npm run build` writes compiled JavaScript to `dist/`. `npm test` runs controlled checks without loading local environment files. The Redis integration test needs `redis-server` on PATH to launch an isolated loopback instance. `npm start` runs the compiled output with variables supplied by the process environment. In production the app trusts one reverse-proxy hop, as specified for Nginx.

Set `VIVAHOS_TEST_MONGOD` to a local `mongod` executable when running `npm test` to include the MongoDB user and onboarding tests. The onboarding test uses an isolated loopback replica set so it can verify MongoDB transactions with synthetic data.

## Postman

Import the [VivahOS V1 collection](docs/postman/VivahOS_V1.postman_collection.json) and [VivahOS Local environment](docs/postman/VivahOS_Local.postman_environment.json) together. **System Health** works with the loopback base URL. For **Authentication**, use the default localhost HTTP URL with the development settings above, or set an HTTPS `baseUrl`. The collection sends the required frontend origin on localhost HTTP requests. Obtain a Google ID token through the approved web sign-in flow and set it only in the local value of `googleIdToken`. Run **Google sign-in**, **Hydrate current session**, then **Logout** with Postman's cookie jar enabled. A subsequent hydration call should return 401. Keep tokens and session cookies out of shared exports.
