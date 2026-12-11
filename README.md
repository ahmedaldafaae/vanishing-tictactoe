# Vanishing Tic Tac Toe

**Play online: <https://vanishing-tic-tac-toe-4v0jzr.freebuff.site>**

Two-player tic tac toe for a phone or a PC. Each player keeps **three** marks on
the board. A fourth mark makes the oldest mark vanish.

Play with a friend far away, or pass one phone between two people.

The game runs in two places:

- **Hosted** on Freebuff Sites: `worker/app.mjs` (Cloudflare Worker) with a D1
database. It needs no sign-in and no server to manage.
- **On a computer or a Node host** (Docker, Render): `server.js` with WebSocket.

Both use the same page in `public/` and the same rules.

## The rule

- A normal 3x3 board. X always starts.
- Each player has at most three marks on the board.
- Place a fourth mark and your oldest mark disappears.
- The oldest mark of a player who has three marks looks faded, and that player's
  card says "next mark vanishes".
- Three in a row (row, column or diagonal) wins the round. The winning line is
  drawn on the board.
- A round lasts five minutes. The clock starts with the first mark, and the
  screen shows the time left next to the turn. If no one gets three in a row in
  time, the round stops with "Time up", and "Play again" starts a new one.
- A fourth mark that completes a line wins at once. The vanish step does not
  happen on that move.
- After a win, both players must press "Play again". The new round starts with X.

## Run it on your computer

```bash
cd vanishing-tictactoe
npm install
npm start
```

Open <http://localhost:3000>. The port comes from `PORT`, so `PORT=8080 npm start`
also works.

The hosted build (Worker + D1) runs locally with Wrangler:

```bash
npx wrangler dev -c worker/wrangler.jsonc
```

Open <http://127.0.0.1:8787>. The page sees the Worker API and plays over HTTP
instead of WebSocket.

To play with a friend on the same network, both open
`http://<your-computer-ip>:3000`. For a friend in another place, deploy it
(below); the free hosts give you an `https://` link.

## Deploy it

**Render (free web service, one click after the repo is on GitHub)**

1. Push this folder to a GitHub repo.
2. In Render: **New > Blueprint**, pick the repo. Render reads `render.yaml`.
3. Wait for the deploy, then open the `https://<name>.onrender.com` link.

Free Render services sleep after 15 minutes without visitors. The first visit
after that takes ~30 seconds to wake up.

**Docker (any host)**

```bash
docker build -t vanishing-tictactoe .
docker run -p 8080:8080 -e PORT=8080 vanishing-tictactoe
```

The image needs no build step and no files outside the folder.

## How Ahmed and his friend connect

1. Ahmed opens the link, then taps **Create game**.
2. The screen shows a room code like `QPNGV` and a **Share** button.
3. Ahmed taps **Share** (or copies the address, which ends in `?room=QPNGV`) and
   sends it to his friend.
4. The friend opens the link. The game starts at once. X plays first.
5. If the friend types the code on the home screen instead, that also works.
6. Only two players fit in a room. A third person sees "This game is full."
7. If a player drops off, the other sees "Opponent left" and can share the code
   again. The same player can come back to the same seat (the board is kept).

**Play on this device** needs no server and no internet. Two people share one
screen and take turns.

## Files

| Path | What it is |
| --- | --- |
| `server.js` | Express + WebSocket server. Owns every board and checks every move. |
| `worker/app.mjs` | The hosted build: same rules on a Cloudflare Worker, rooms in D1. |
| `worker/wrangler.jsonc` | Local Wrangler config for the hosted build. |
| `sites.manifest.json` | Freebuff Sites deploy manifest. |
| `public/game-core.js` | The rules (three marks, vanish, win). Used by the server and the browser. |
| `public/index.html` | Home screen and game screen. |
| `public/style.css` | All styles. No images, no external fonts. |
| `public/app.js` | Screens, board, animations, online play, local play. |
| `public/manifest.webmanifest`, `public/icon.svg` | Add to home screen on a phone. |
| `Dockerfile`, `render.yaml` | Deployment. |
| `test/smoke-test.js` | Two-client server test. |
| `test/clock-test.js` | The five minute clock, without waiting five minutes. |

## Test it

```bash
# Node server
PORT=3100 npm start
node test/smoke-test.js

# Hosted build
npx wrangler dev -c worker/wrangler.jsonc
node test/http-smoke-test.js
```

`URL=http://host:port` points either test at another server.

`node test/clock-test.js` checks the round clock. It needs no server.

## Limits

- **Hosted build:** a player's seat looks empty after 12 seconds without a poll,
  so the other player can see "Opponent left". Moves arrive in about one second
  (the page polls). Rooms are removed after 6 hours with no moves.
- **Node build:** rooms live in the memory of one process. A restart removes the
  rooms, and the game does not run on more than one server instance.
- No accounts, no sign-in. A room code is the only key, so share it with care.
