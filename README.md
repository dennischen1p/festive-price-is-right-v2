# The Festive Price Is Right

A holiday price-guessing game with a shared leaderboard.

- Players enter their full name and work email, then guess the price of 8 items (USD, up to 2 decimal places).
- Each round shows the actual price and the difference: |guess - actual|. Over and under both count.
- The total difference is added up across all 8 rounds. The lowest total is #1 on the leaderboard.
- One attempt per work email (not case-sensitive). Names can repeat. Emails are never shown on the public leaderboard.
- Refreshing the page resumes the same game instead of restarting it.
- Prices stay on the server and are only revealed after a player guesses that round.

## Project layout

```
public/            Frontend (game at /, host page at /admin)
api/               Vercel serverless functions (one file per API route)
lib/items.js       Items, images, and prices (edit prices here, in cents)
lib/game.js        Game rules, shared by Vercel and the standalone server
lib/admin.js       Host actions: login, closing time, player removal, CSV export
lib/schedule.js    Closing time logic
lib/store.js       PostgreSQL storage (in-memory fallback for local testing)
server.js          Standalone server (local testing, Docker, Northflank). Not used on Vercel.
Dockerfile         Only needed for Docker hosts such as Northflank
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
| `DATABASE_URL` | Yes (in production) | PostgreSQL connection string. `POSTGRES_URL` and `POSTGRES_URI` are also accepted. |
| `ADMIN_KEY` | Yes | Password for the host page at `/admin`. Use a long random value. |
| `ALLOWED_EMAIL_DOMAINS` | Recommended | Comma-separated work email domains allowed to play, for example `agilebits.com,1password.com`. Leave unset to accept any email. |
| `GAME_CLOSES_AT` | No | When submissions close, for example `2026-12-02T17:00:00-05:00`. Leave unset to stay open. |
| `DB_SSL` | No | Set to `false` if the database was created without TLS. |
| `PORT` | No | Defaults to `8080`. |

## Organizer view (/admin)

Click "Organizer login" at the bottom of the game (or go to `https://YOUR-APP-URL/admin`) and log in with the `ADMIN_KEY` value. From there you can:

- Set the date and time submissions close (in your own time zone), close submissions immediately, or remove the deadline.
- See everyone who has played, including games still in progress.
- Remove a player so they can play again.
- Export the leaderboard as a CSV file (rank, name, work email, total difference, timestamps, and every guess).

A closing time set in the organizer view overrides `GAME_CLOSES_AT` and takes effect immediately, with no redeploy.

## Close submissions with an environment variable (optional)

Set `GAME_CLOSES_AT` to a date, time, and time zone offset:

| Example | Meaning |
|---|---|
| `2026-12-02T17:00:00-05:00` | Dec 2, 5:00 PM Eastern |
| `2026-12-02T17:00:00-06:00` | Dec 2, 5:00 PM Central |
| `2026-12-02T17:00:00-08:00` | Dec 2, 5:00 PM Pacific |

- Players see a banner with the closing time (in their own time zone) and a countdown.
- After that moment, nobody can start a game or submit a guess. Games not finished by then do not count.
- The leaderboard stays visible and is labeled "Final leaderboard".
- On Vercel, redeploy after adding or changing the variable. To reopen, remove the variable or set a later time, then redeploy.
- If the value is not in this format, the game shows an error explaining how to fix it.

## Remove a player (admin)

```
curl -X DELETE "https://YOUR-APP-URL/api/admin/player?name=Jane%20Doe" -H "x-admin-key: YOUR_ADMIN_KEY"
```

## Deploy on Vercel

1. Push this folder to a GitHub repository.
2. In Vercel, choose Add New > Project and import the repository.
3. In the project settings before deploying:
   - Framework Preset: `Other`
   - Build Command: leave empty
   - Output Directory: `public`
4. Deploy. The page loads, but the game shows errors until the database is connected.
5. In the project, open the Storage tab > Create Database > choose Neon (Postgres) > connect it to this project for all environments. This adds `DATABASE_URL` automatically.
6. Settings > Environment Variables: add `ADMIN_KEY` with a long random value.
7. Deployments > open the latest deployment > Redeploy. Environment variables only apply to new deployments.
8. Open the site and play a test game. Tables are created automatically. Remove the test player with the admin command above.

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
