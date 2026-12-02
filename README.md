# VivahOS Server

Run these commands from the server repository using Node.js 24.12 or a later 24.x release and its bundled npm.

1. Run `npm ci`.
2. Populate your local environment using the variable names in `.env.example`. Keep the connection URLs in your local `.env` or process environment.
3. Run `npm run dev` to compile and listen at `http://127.0.0.1:3000`. Use Ctrl+C to stop the server.

| Variable | Accepted values |
| --- | --- |
| `NODE_ENV` | `development`, `test`, or `production` |
| `PORT` | A whole number from 1 through 65535 |
| `MONGODB_URI` | Required `mongodb+srv://` or `mongodb://` connection URI |
| `REDIS_URL` | Required `rediss://` or `redis://` connection URL. Use the scheme for your Redis Cloud endpoint. |
| `FRONTEND_ORIGIN` | Optional exact HTTP(S) origin for local browser calls, with no trailing slash. Required as HTTPS in production. |

`GET /api/v1/health` returns 200 when both services respond to a ping and 503 while either service is unavailable, including during initial connection. The HTTP listener stays up while the clients reconnect.

`npm run typecheck` checks TypeScript without emitting files. `npm run build` writes compiled JavaScript to `dist/`. `npm test` runs controlled checks without loading local environment files. The Redis integration test needs `redis-server` on PATH to launch an isolated loopback instance. `npm start` runs the compiled output with variables supplied by the process environment. In production the app trusts one reverse-proxy hop, as specified for Nginx.

## Postman

Import the [VivahOS V1 collection](docs/postman/VivahOS_V1.postman_collection.json) and [VivahOS Local environment](docs/postman/VivahOS_Local.postman_environment.json) together. Select **VivahOS Local** and adjust the port in `baseUrl` if you change `PORT`. The **System Health** folder contains the public health request and examples for 200 and 503. Keep Google ID tokens and session cookies local once sign-in is available.
