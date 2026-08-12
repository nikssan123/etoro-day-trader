# Dashboard

A read-only web view of the trading bot: performance against benchmarks, the learning
statistics, open positions with their theses, learned rules, and whether the schedule is
actually firing.

TypeScript throughout — Express API + React (Vite) frontend, served by one Node process.

## Who it is for, and what that costs

It is built to be read on a phone by someone who does not trade. Two consequences run
through the whole frontend:

- **Plain English first, jargon second.** Every enumeration the bot writes — `stop_hit`,
  `late_entry`, `above_sma50`, tier names — is translated in `web/src/lang.ts`, which is
  the only place those strings are spelled out. R is still the lead unit because it is
  the bot's own, but it is always shown next to its value in dollars. Anything that
  cannot be said plainly gets a `?` that opens a definition.
- **No hover-only information.** A phone has no hover, so every explainer is a tap that
  opens a real dialog, chart readings come from `pointer` events (tap and drag both
  work), and bar-chart sample sizes are printed under each bar rather than hidden in a
  tooltip.

Layout follows from the same constraint. The dense tables are gone: open positions are
cards, closed trades and cycle runs are rows that stack to two lines on a narrow screen,
and long lists grow via a "show all" button instead of a nested scrollbar. The four views
(`Now`, `Growth`, `Learning`, `History`) live in `web/src/views/` and are addressed by URL
hash, so Android's back button steps between them.

`web/src/derive.ts` holds the numbers the API does not return directly — freshness,
growth versus benchmarks, the dollar value of 1R, and the money a position stands to win
or lose. Those functions return `null` rather than guessing when the bot's record is
incomplete; nothing on screen is estimated.

## It is read-only, and that is the security model

There is no endpoint that can place a trade, close a position, or change a rule. The
container mounts `data/` and `strategy/` **read-only** and has no eToro credentials and no
Claude Code. Even a fully compromised session cannot cost money — the worst case is
someone reads your trade history.

Everything else is defence in depth:

- **scrypt** password hash (Node stdlib), never the password itself
- **JWT in an httpOnly, SameSite=Strict, Secure cookie** — page scripts cannot read it,
  and another site cannot replay it
- **Rate limited login** — 10 attempts per 15 minutes per IP
- **helmet** with a strict CSP; no external origins are permitted
- `cap_drop: ALL`, `no-new-privileges`, non-root user, 512 MB cap
- **No published port.** The reverse proxy reaches it over an internal Docker network, so
  this container opens nothing on the host itself.

## Setup

### 1. Secrets

One command, run from the repo root:

```bash
bin/dashboard-secrets.sh
```

It builds the image if needed, prompts twice for a password (hidden), and writes
`.env.dashboard` with mode 600 containing the scrypt hash and a fresh 32-byte
`JWT_SECRET`. Re-run it to rotate — changing `JWT_SECRET` logs out every session.

**The password is piped in on stdin, never passed as an argument.** An argument would be
saved to your shell history and visible in `ps` to every user on the box while it runs.
For the same reason, don't paste the password into a command yourself.

Doing it by hand instead:

```bash
cp .env.dashboard.example .env.dashboard
printf '%s' 'your password' | docker run --rm -i etoro-trading-dashboard:latest \
  node server/dist/hash-password.js     # -> DASHBOARD_PASSWORD_HASH
openssl rand -hex 32                    # -> JWT_SECRET
```

> **Why a separate file from `.env`?** Two reasons, both found the hard way here.
> Docker compose interpolates `$` in env values, including from `env_file` on current
> versions — a bcrypt hash (`$2b$12$…`) came through mangled as `$$2a$$12/cQgnyqG…`,
> which would have produced a login that silently never succeeded. The scrypt format used
> now contains no `$` at all, and the server validates the hash shape at boot so a damaged
> value fails loudly instead of mysteriously. The split also keeps `ETORO_USER_KEY` out of
> the internet-facing container entirely.
>
> The compose `env_file` entry is marked `required: false` so that the file's *absence*
> doesn't block the very command that creates it. The server still refuses to start
> without the values, so nothing can come up unauthenticated.

### 2. Domain

The container publishes no port. It joins the external `web` Docker network under the
alias **`trading-dashboard`**, and the reverse proxy that already owns `:80/:443` on the
host routes your domain to `trading-dashboard:8080`. TLS terminates on your own box.

1. Create the shared network once per host, if it does not exist:
   `docker network create web`
2. Point an **A record** for the hostname (e.g. `bot.yourdomain.com`) at the VPS IP. If
   the zone is on Cloudflare, keep it **DNS-only** (grey cloud) so the proxy can complete
   its own ACME challenge and see real client IPs.
3. Add a site block to the host's Caddyfile:
   ```caddy
   bot.yourdomain.com {
       encode zstd gzip
       reverse_proxy trading-dashboard:8080
   }
   ```
   An explicit block matters if that Caddy also serves wildcard or on-demand-TLS sites —
   otherwise the hostname falls through to a catch-all that will refuse it a certificate.
4. Reload the proxy, then `docker compose up -d`.

The dashboard is then at `https://bot.yourdomain.com`. The certificate is issued
automatically on the first request; no wildcard and no DNS-01 credentials are involved.

The app sets `trust proxy` to exactly one hop, so the login rate limiter keys on the real
client IP behind that proxy — do not chain a second one in front without adjusting it.

## Local development

```bash
cd dashboard && npm install

export DASHBOARD_PASSWORD_HASH="$(node server/dist/hash-password.js 'local dev password')"
export JWT_SECRET=$(openssl rand -hex 32)
export DATA_DIR=../data STRATEGY_DIR=../strategy

npm run build
npm start                 # http://localhost:8080
npm run dev               # Vite on :5173 proxying the API to :8080
```

`npm run typecheck` covers both workspaces.

## What the numbers mean

The dashboard leads with **rolling 20-trade expectancy in R** (labelled "Average result
per trade"), not equity, because equity going up proves nothing — a rising market lifts a
bad strategy. The performance chart indexes the account and every benchmark to 100 at the
first data point, which is what lets them share a single axis and makes "is this beating
the market" answerable at a glance.

Rules show their tier: only `established` (n≥30) may veto a trade, `provisional` (n≥10) may
only tilt ranking, and `hypothesis` (n<10) changes nothing. If the rules list stays full of
`provisional` entries, cohorts are probably fragmenting on inconsistent signal-tag spellings.
