# VivahOS Server

Run these commands from the server repository using Node.js 24.12 or a later 24.x release and its bundled npm. This scaffold runs locally without external services.

1. Run `npm ci`.
2. Copy `.env.example` to `.env` and keep it local.
3. Run `npm run dev` to compile and listen at `http://127.0.0.1:3000`. Use Ctrl+C to stop the server. The scaffold registers zero API routes, so an HTTP request receives Express's default 404.

| Variable | Accepted values |
| --- | --- |
| `NODE_ENV` | `development`, `test`, or `production` |
| `PORT` | A whole number from 1 through 65535 |

`npm run typecheck` checks the strict TypeScript configuration without emitting files. `npm run build` writes compiled JavaScript to `dist/`. For an isolated test process, set `NODE_ENV=test` and an unused `PORT` before running `npm start`. A deployment supplies `NODE_ENV=production` and `PORT` through its runtime environment. `npm start` uses the compiled output and the supplied environment.

## Postman

Import the [VivahOS V1 collection](docs/postman/VivahOS_V1.postman_collection.json) and [VivahOS Local environment](docs/postman/VivahOS_Local.postman_environment.json) together. Select **VivahOS Local** and adjust the port in `baseUrl` if you change `PORT`. The collection is empty until the first API route is implemented. Keep Google ID tokens and session cookies local once sign-in is available.
