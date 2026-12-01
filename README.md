# The Festive Price Is Right

A holiday price-guessing game with a shared leaderboard.

- Players enter their name, then guess the price of 8 items (USD, up to 2 decimal places).
- Each round shows the actual price and the difference: |guess - actual|. Over and under both count.
- The total difference is added up across all 8 rounds. The lowest total is #1 on the leaderboard.
- One attempt per name (not case-sensitive). Refreshing the page resumes the same game instead of restarting it.
- Prices stay on the server and are only revealed after a player guesses that round.

## Project layout

```
server.js          Node HTTP server and API (no framework)
src/items.js       Items, images, and prices (edit prices here, in cents)
src/store.js       PostgreSQL storage (in-memory fallback for local testing)
public/            Frontend (HTML, CSS, JS, images)
Dockerfile         Used by Northflank to build the app
```

## Run locally (optional)

Requires Node 20+.

```
npm install
npm start
```

Open http://localhost:8080. Without `DATABASE_URL`, data is stored in memory and lost on restart.

## Environment variables

| Name | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | Yes (in production) | PostgreSQL connection string. `POSTGRES_URI` is also accepted. |
| `ADMIN_KEY` | Recommended | Lets you remove a player so they can replay (for example, a typo in their name). |
| `DB_SSL` | No | Set to `false` if the database was created without TLS. |
| `PORT` | No | Defaults to `8080`. |

## Remove a player (admin)

```
curl -X DELETE "https://YOUR-APP-URL/api/admin/player?name=Jane%20Doe" -H "x-admin-key: YOUR_ADMIN_KEY"
```

## Deploy on Northflank

1. Push this folder to a GitHub repository.
2. In Northflank, create a project on Northflank Cloud and pick a region close to your players.
3. Addons > Create new addon > PostgreSQL. Turn on TLS, keep it private, and use the smallest size.
4. Create a service > Combined service. Connect GitHub, pick this repo and the `main` branch, and choose Dockerfile as the build type.
5. Under Networking, make sure port `8080` is exposed as HTTP and set to public.
6. Secret groups > Create secret group. Under Linked addons, pick the PostgreSQL addon, select its connection string, and give it the alias `DATABASE_URL`. Add `ADMIN_KEY` with a long random value. Restrict the group to this service.
7. Deploy. In the service logs you should see `Using PostgreSQL storage.` and `running on port 8080`.
8. Open the public URL from the service page and play a test game. To remove the test player afterwards, use the admin command above.

Tables are created automatically on the first start.
