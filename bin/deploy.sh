#!/bin/bash
# Deploy the latest committed version to the always-on host.
#
#   bin/deploy.sh                     # deploy origin/main
#   bin/deploy.sh --push              # push local main first, then deploy it
#   bin/deploy.sh --dry-run           # show exactly what would happen, change nothing
#   bin/deploy.sh --ref <sha>         # deploy (or roll back to) a specific commit
#   bin/deploy.sh --build always      # force an image rebuild (also updates Claude Code)
#
# Deployment model, for context on why this script is shaped the way it is:
#
#   * The host holds a plain git clone at $DEPLOY_PATH, run by `docker compose`.
#     Deploying is "fetch, fast-forward, rebuild what changed, up -d" — nothing is
#     copied from this machine, so only *pushed* commits can ever be deployed.
#   * The repo is bind-mounted into the bot container (`.:/app`), so bin/, prompts/
#     and CLAUDE.md take effect on the next cycle with no rebuild. Only things baked
#     into an image need one: docker/Dockerfile, docker/entrypoint.sh, docker/crontab,
#     and the whole dashboard/ tree.
#   * data/ and strategy/ are the live trade history. They are tracked by git AND
#     written continuously by the bot, so the working tree there is permanently dirty.
#     That is why this script never runs `reset --hard`, `checkout .` or `clean`:
#     trades.jsonl is append-only and is the only evidence the learning loop has.
#
# Three things it refuses to do without an explicit override, each of which has cost
# somebody real data or a trading cycle somewhere:
#
#   1. Restart while a cycle is mid-flight (--force-cycle) — a killed run can leave a
#      filled order with no recorded thesis, which is worse than no trade at all.
#   2. Restart in the minutes before a cycle fires (--force-cycle) — supercronic does
#      not run jobs it missed while the container was rebuilding; the cycle is simply
#      skipped.
#   3. Apply a commit that modifies data/ or strategy/ (--allow-state-changes) — that
#      would overwrite live history with whatever was committed from a laptop.

set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

HOST="${DEPLOY_SSH_HOST:-}"
PATH_REMOTE="${DEPLOY_PATH:-/srv/trading-bot}"
REF=""
PUSH=0
FORCE_CYCLE=0
ALLOW_STATE=0
BUILD_MODE="auto"      # auto | always | never
PULL_BASE=0
WINDOW=10              # minutes of clearance required before the next scheduled cycle
DRY=0

usage() {
    sed -n '2,/^set -euo/p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//; $d'
    cat <<'USAGE'
Options:
  --host USER@HOST     target host          (default: $DEPLOY_SSH_HOST)
  --path DIR           repo path on host    (default: $DEPLOY_PATH or /srv/trading-bot)
  --ref REF            commit/branch to deploy (default: origin/main)
  --push               push the current branch to origin before deploying
  --build MODE         auto (rebuild only what changed) | always | never
  --pull               also pull fresh base images when building
  --window MIN         minutes of clearance required before the next cycle (default 10)
  --force-cycle        deploy even if a cycle is running or imminent
  --allow-state-changes  permit a commit that rewrites data/ or strategy/
  --dry-run            report the plan, change nothing
  -h, --help           this text
USAGE
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --host)  HOST="$2"; shift 2 ;;
        --path)  PATH_REMOTE="$2"; shift 2 ;;
        --ref)   REF="$2"; shift 2 ;;
        --push)  PUSH=1; shift ;;
        --build) BUILD_MODE="$2"; shift 2 ;;
        --pull)  PULL_BASE=1; shift ;;
        --window) WINDOW="$2"; shift 2 ;;
        --force-cycle) FORCE_CYCLE=1; shift ;;
        --allow-state-changes) ALLOW_STATE=1; shift ;;
        --dry-run) DRY=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "unknown option: $1" >&2; usage >&2; exit 64 ;;
    esac
done

case "$BUILD_MODE" in auto|always|never) ;; *)
    echo "--build must be auto, always or never" >&2; exit 64 ;;
esac

if [[ -z "$HOST" ]]; then
    echo "No target host. Set DEPLOY_SSH_HOST or pass --host user@host." >&2
    exit 64
fi

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m !!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mFATAL\033[0m %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------- local preflight

BRANCH="$(git rev-parse --abbrev-ref HEAD)"

# Only committed-and-pushed work can deploy, so say plainly when the tree you are
# looking at is not the tree that will run. data/ is excluded from the warning: on a
# dev machine it is stale local output, never part of what deploys.
DIRTY="$(git status --porcelain -- . ':(exclude)data' ':(exclude)strategy' | head -20)"
[[ -n "$DIRTY" ]] && {
    warn "uncommitted changes — these will NOT be deployed:"
    printf '       %s\n' $(echo "$DIRTY" | awk '{print $NF}') >&2
}

say "fetching origin"
git fetch --quiet origin || die "cannot reach origin"

if [[ -z "$REF" ]]; then
    REF="origin/main"
    AHEAD="$(git rev-list --count origin/main..HEAD)"
    if (( AHEAD > 0 )); then
        if (( PUSH )); then
            say "pushing $AHEAD local commit(s) to origin/$BRANCH"
            (( DRY )) || git push origin "$BRANCH"
            (( DRY )) && warn "--dry-run: not actually pushing"
            git fetch --quiet origin
        else
            die "$AHEAD local commit(s) are not on origin — the host pulls from GitHub,
      so they cannot deploy. Re-run with --push, or push them yourself."
        fi
    fi
fi

TARGET="$(git rev-parse --verify "${REF}^{commit}" 2>/dev/null)" \
    || die "cannot resolve ref: $REF"
say "target $REF = ${TARGET:0:8}  $(git log -1 --format=%s "$TARGET")"

ssh -o BatchMode=yes -o ConnectTimeout=10 "$HOST" true 2>/dev/null \
    || die "cannot ssh to $HOST (needs key-based auth)"

# ---------------------------------------------------------------- remote execution
#
# The remote half runs as one script over a single ssh session, so a dropped connection
# cannot leave the deploy half-applied between two separate ssh calls.
#
# It is spooled to a temp file and run from there rather than piped into `bash -s`.
# With `bash -s` the script IS stdin, so the first command that reads stdin —
# `docker compose exec` does, even with -T — swallows the remainder of the script and
# the deploy ends early while reporting success. Spooling first leaves stdin at EOF.

say "deploying to $HOST:$PATH_REMOTE"
echo

REMOTE_ARGS="$(printf '%q ' "$PATH_REMOTE" "$TARGET" "$FORCE_CYCLE" "$ALLOW_STATE" \
                             "$BUILD_MODE" "$PULL_BASE" "$WINDOW" "$DRY")"

ssh -o BatchMode=yes "$HOST" \
    "T=\$(mktemp /tmp/tb-deploy.XXXXXX) && cat >\"\$T\" && \
     bash \"\$T\" $REMOTE_ARGS; rc=\$?; rm -f \"\$T\"; exit \$rc" <<'REMOTE'
set -euo pipefail

REPO="$1"; TARGET="$2"; FORCE_CYCLE="$3"; ALLOW_STATE="$4"
BUILD_MODE="$5"; PULL_BASE="$6"; WINDOW="$7"; DRY="$8"

say()  { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m !!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mFATAL\033[0m %s\n' "$*" >&2; exit 1; }
run()  { if [[ "$DRY" == 1 ]]; then echo "       would run: $*"; else "$@"; fi; }

cd "$REPO" 2>/dev/null || die "$REPO does not exist on this host.
      First-time setup is not automated because it needs secrets and an interactive
      login. See README.md 'Deploying to a server'."

[[ -f docker-compose.yml && -d .git ]] || die "$REPO is not the trading-bot repo"
[[ -f .env ]]           || die "$REPO/.env is missing — the bot cannot start without ETORO_USER_KEY"
[[ -f .env.dashboard ]] || die "$REPO/.env.dashboard is missing — run bin/dashboard-secrets.sh"

CURRENT="$(git rev-parse HEAD)"

# ---- 1. do not interrupt a cycle -------------------------------------------------
#
# docker top rather than the .cycle.pid file: the pid in that file belongs to the
# container's namespace and goes stale if a run is killed, whereas the process table
# cannot lie about whether a run is in flight right now.
if docker top trading-bot 2>/dev/null | grep -q 'trade-cycle\.sh'; then
    CYCLE="$(docker top trading-bot | grep -o 'trade-cycle\.sh [a-z]*' | head -1)"
    if [[ "$FORCE_CYCLE" == 1 ]]; then
        warn "a cycle is running ($CYCLE) — proceeding anyway (--force-cycle)"
    else
        die "a cycle is running right now: $CYCLE
      Rebuilding would kill it mid-run, which can leave a filled order with no
      recorded thesis. Wait for it to finish, or pass --force-cycle.
      Watch it with:  docker compose logs -f bot   (in $REPO on this host)"
    fi
fi

# ---- 2. do not land in the minutes before a cycle --------------------------------
#
# supercronic does not make up jobs missed while the container was down, so a rebuild
# that straddles 16:47 does not delay the primary entry window — it deletes it.
NEXT="$(python3 - "$WINDOW" <<'PY' 2>/dev/null || true
import re, sys
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

tz = "UTC"
try:
    for line in open(".env"):
        if line.startswith("TZ="):
            tz = line.split("=", 1)[1].strip() or "UTC"
except OSError:
    pass

def field(spec, value, lo, hi):
    for part in spec.split(","):
        step = 1
        if "/" in part:
            part, s = part.split("/", 1)
            step = int(s)
        if part == "*":
            start, end = lo, hi
        elif "-" in part:
            a, b = part.split("-", 1)
            start, end = int(a), int(b)
        else:
            start = end = int(part)
            if step == 1 and start == value:
                return True
        if start <= value <= end and (value - start) % step == 0:
            return True
    return False

jobs = []
for raw in open("docker/crontab"):
    line = raw.strip()
    # Only real cycles matter. The */2 snapshot job is one API call; restarting
    # through it costs nothing but a two-minute-stale dashboard.
    if line.startswith("#") or "trade-cycle.sh" not in line:
        continue
    f = re.split(r"\s+", line)[:5]
    if len(f) == 5:
        jobs.append((f, line.split("trade-cycle.sh")[1].strip()))

now = datetime.now(ZoneInfo(tz)).replace(second=0, microsecond=0)
for i in range(1, 7 * 1440 + 1):   # a week, so a Saturday deploy still reports Monday
    t = now + timedelta(minutes=i)
    for (mi, h, dom, mon, dow), name in jobs:
        cron_dow = (t.weekday() + 1) % 7
        # Standard cron: when both day fields are restricted they OR together.
        day_ok = (field(dom, t.day, 1, 31) and field(dow, cron_dow, 0, 6)) \
            if (dom == "*" or dow == "*") \
            else (field(dom, t.day, 1, 31) or field(dow, cron_dow, 0, 6))
        if field(mi, t.minute, 0, 59) and field(h, t.hour, 0, 23) \
                and field(mon, t.month, 1, 12) and day_ok:
            print(f"{i} {name} {t:%H:%M %Z}")
            sys.exit(0)
PY
)"
if [[ -n "$NEXT" ]]; then
    read -r MINS CYCLE_NAME AT <<<"$NEXT"
    if (( MINS <= WINDOW )); then
        if [[ "$FORCE_CYCLE" == 1 ]]; then
            warn "'$CYCLE_NAME' fires in ${MINS}m — it will likely be skipped (--force-cycle)"
        else
            die "the '$CYCLE_NAME' cycle fires in ${MINS} minutes (at $AT).
      A rebuild takes longer than that, and supercronic never runs a job it missed,
      so that cycle would be lost outright. Deploy after it, or --force-cycle."
        fi
    else
        say "next cycle: $CYCLE_NAME at $AT (in ${MINS}m) — clear"
    fi
fi

# ---- 3. snapshot the live state before touching anything -------------------------
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
if [[ "$DRY" != 1 ]]; then
    mkdir -p .deploy-backups
    # data/history is the backtest candle cache — tens of MB, gitignored, and re-fetchable
    # from the API. Backing it up ten times over would dwarf the state it exists to protect.
    tar czf ".deploy-backups/state-$STAMP.tgz" --exclude='data/history' data strategy \
        2>/dev/null || true
    # Keep ten. These are ~100 KB each; the point is a cheap undo, not an archive.
    ls -1t .deploy-backups/state-*.tgz 2>/dev/null | tail -n +11 | xargs -r rm -f
    say "backed up data/ + strategy/ to .deploy-backups/state-$STAMP.tgz"
fi

# ---- 4. move the checkout --------------------------------------------------------
git fetch --quiet --prune origin || die "git fetch failed on the host"
git rev-parse --verify --quiet "${TARGET}^{commit}" >/dev/null \
    || die "commit ${TARGET:0:8} is not on this host after fetch — is it pushed?"

if [[ "$CURRENT" == "$TARGET" ]]; then
    say "already at ${TARGET:0:8} — no code change"
    CHANGED=""
else
    CHANGED="$(git diff --name-only "$CURRENT" "$TARGET")"

    # The guard that matters. data/ and strategy/ are tracked but are live state; a
    # commit that touches them would replace real trade history with a laptop's copy.
    STATE_HIT="$(echo "$CHANGED" | grep -E '^(data|strategy)/' || true)"
    if [[ -n "$STATE_HIT" ]]; then
        if [[ "$ALLOW_STATE" == 1 ]]; then
            warn "incoming commit rewrites live state (--allow-state-changes):"
            printf '       %s\n' $STATE_HIT >&2
        else
            die "the incoming commit modifies live trading state:
$(printf '        %s\n' $STATE_HIT)
      Applying it would overwrite the append-only history this host has been
      writing. Almost certainly you want to drop those files from the commit
      (they belong in .gitignore) rather than pass --allow-state-changes."
        fi
    fi

    if git merge-base --is-ancestor "$CURRENT" "$TARGET"; then
        say "fast-forward ${CURRENT:0:8} -> ${TARGET:0:8} ($(echo "$CHANGED" | wc -l | tr -d ' ') files)"
        run git merge --ff-only "$TARGET"
    else
        # Rollback, or a rewritten branch. `reset --keep` moves HEAD but aborts rather
        # than discarding local modifications — unlike `--hard`, which would take
        # trades.jsonl with it.
        warn "${TARGET:0:8} is not a descendant of ${CURRENT:0:8} — treating as a rollback"
        run git reset --keep "$TARGET"
    fi
fi

# ---- 5. rebuild only what is baked into an image ---------------------------------
#
# The bot mounts the repo, so its image only carries the runtime: Claude Code,
# supercronic, the entrypoint and the crontab. The dashboard compiles its source in,
# so any dashboard/ change needs a build.
SERVICES=()
case "$BUILD_MODE" in
    always)
        SERVICES=(bot dashboard)
        say "rebuilding both images (--build always; this also pulls the latest Claude Code)"
        ;;
    never)
        say "skipping builds (--build never)"
        ;;
    auto)
        if [[ -n "$CHANGED" ]]; then
            if echo "$CHANGED" | grep -qE '^(docker/|\.dockerignore$|docker-compose\.yml$)'; then
                SERVICES+=(bot)
            fi
            if echo "$CHANGED" | grep -qE '^(dashboard/|docker-compose\.yml$)'; then
                SERVICES+=(dashboard)
            fi
        fi
        if (( ${#SERVICES[@]} )); then
            say "rebuilding: ${SERVICES[*]}"
        else
            say "no image inputs changed — bind-mounted code is already live"
        fi
        ;;
esac

if (( ${#SERVICES[@]} )); then
    BUILD_ARGS=()
    if [[ "$PULL_BASE" == 1 ]]; then BUILD_ARGS+=(--pull); fi
    run docker compose build "${BUILD_ARGS[@]}" "${SERVICES[@]}"
fi

# up -d is a no-op for containers whose image and config are unchanged, which is what
# makes re-running this script safe. Never `down` first: that would drop the
# claude-home volume's login and leave every cycle failing to authenticate.
run docker compose up -d --remove-orphans

# ---- 6. verify ------------------------------------------------------------------
if [[ "$DRY" == 1 ]]; then
    echo
    say "dry run — nothing was changed"
    exit 0
fi

echo
say "verifying"

FAIL=0
for c in trading-bot trading-dashboard; do
    STATE="$(docker inspect -f '{{.State.Status}}' "$c" 2>/dev/null || echo missing)"
    [[ "$STATE" == running ]] || { warn "$c is $STATE"; FAIL=1; }
done

# The dashboard declares a healthcheck; wait for it rather than reporting "started".
for _ in $(seq 1 18); do
    H="$(docker inspect -f '{{.State.Health.Status}}' trading-dashboard 2>/dev/null || echo none)"
    [[ "$H" == starting ]] || break
    sleep 5
done
case "${H:-none}" in
    healthy) echo "    dashboard   healthy" ;;
    none)    echo "    dashboard   running (no healthcheck reported)" ;;
    *)       warn "dashboard health: $H"; FAIL=1 ;;
esac

# The bot has no healthcheck: what "up" means for it is that supercronic holds the
# schedule and the crontab still parses. An invalid crontab silently trades nothing.
if docker top trading-bot 2>/dev/null | grep -q supercronic; then
    echo "    bot         supercronic holding the schedule"
else
    warn "supercronic is not running in trading-bot — no cycle will fire"; FAIL=1
fi

if docker compose exec -T bot /usr/local/bin/supercronic -test /etc/bot-crontab 2>&1 \
        | grep -q 'crontab is valid'; then
    echo "    crontab     valid ($(grep -c 'trade-cycle.sh' docker/crontab) cycles)"
else
    warn "crontab did not validate"; FAIL=1
fi

# End-to-end smoke test: credentials in, eToro out. Read-only (prints, writes nothing).
# Non-fatal — a shared 120/60s read budget means a failure here can be a rate limit
# rather than a broken deploy.
if EQ="$(docker compose exec -T bot bin/etoro portfolio 2>/dev/null | python3 -c \
        'import json,sys; d=json.load(sys.stdin); print("equity ${:,.0f}, {} open positions".format(d["equity"], d["open_positions"]))' \
        2>/dev/null)"; then
    echo "    eToro API   $EQ"
else
    warn "could not read the portfolio through the container — check credentials:"
    warn "  ssh <host> 'cd $REPO && docker compose logs --tail 30 bot'"
fi

if docker compose logs --since 2m bot 2>/dev/null | grep -q FATAL; then
    warn "FATAL in recent bot logs:"
    docker compose logs --since 2m bot | grep FATAL | tail -3 >&2
    FAIL=1
fi

echo
if (( FAIL )); then
    warn "deployed ${TARGET:0:8}, but verification found problems (see above)"
else
    say "deployed ${TARGET:0:8} — $(git log -1 --format=%s)"
fi
if [[ "$CURRENT" != "$TARGET" ]]; then
    echo "    roll back with:  bin/deploy.sh --ref ${CURRENT:0:8}"
fi
echo "    logs:            ssh <host> 'cd $REPO && docker compose logs -f bot'"

exit $FAIL
REMOTE
