#!/usr/bin/env bash
# Runs the README quickstart (Linux path) end to end in CI: key, backup folder, compose up, setup
# code from the log, create the account and a job over HTTP, run a backup. Keep it in step with the
# README's "Install and run". It skips the clone (CI has the checkout) and the browser (curl instead).
# Never prints the encryption key. Run from the repo root.
set -euo pipefail

ORIGIN=http://localhost:8090
jar=$(mktemp)

cleanup() {
	status=$?
	if [ "$status" -ne 0 ]; then
		echo "quickstart smoke FAILED (exit $status). App log:" >&2
		docker compose logs app >&2 || true
	fi
	docker compose down -v || true
	rm -f "$jar"
	exit "$status"
}
trap cleanup EXIT

fail() {
	echo "FAIL: $*" >&2
	exit 1
}

# README step 2 (Linux)
cp .env.example .env

# README step 3: the exact Docker one-liner; the key goes into .env, never to the log.
key=$(docker run --rm node:24-bookworm-slim node -e "console.log(require('crypto').randomBytes(32).toString('base64'))")
[ -n "$key" ] || fail "no key generated"
sed -i "s|^LANDFALL_SECRET_KEY=.*|LANDFALL_SECRET_KEY=${key}|" .env
unset key

# README step 4 (Linux only)
mkdir -p ../landfallhq-backups && sudo chown 1000 ../landfallhq-backups

# README step 5
docker compose up -d --build

echo "waiting for the app to report healthy (up to 180 s)"
healthy=
for _ in $(seq 1 36); do
	if docker compose ps app | grep -q '(healthy)'; then
		healthy=1
		break
	fi
	sleep 5
done
[ -n "$healthy" ] || fail "app never became healthy"

code=$(docker compose logs app | grep 'setup code' | grep -oE '[A-Z0-9]{4}-[A-Z0-9]{4}' | tail -n 1 || true)
[ -n "$code" ] || fail "no setup code in the app log"

# README step 6, over HTTP: create the account, add a job, read it back.
status=$(curl -sS -o /dev/null -w '%{http_code}' -c "$jar" -b "$jar" -H "origin: $ORIGIN" \
	-H 'content-type: application/json' \
	-d "{\"username\":\"smoke\",\"password\":\"smoke-test-password-1\",\"code\":\"$code\"}" \
	"$ORIGIN/api/auth/setup")
[ "$status" = 200 ] || fail "POST /api/auth/setup returned $status, expected 200"

status=$(curl -sS -o /dev/null -w '%{http_code}' -c "$jar" -b "$jar" -H "origin: $ORIGIN" \
	-H 'content-type: application/json' \
	-d '{"company":"Smoke Co","title":"Engineer"}' \
	"$ORIGIN/api/jobs")
[ "$status" = 201 ] || fail "POST /api/jobs returned $status, expected 201"

curl -fsS -b "$jar" -H "origin: $ORIGIN" "$ORIGIN/api/jobs" | grep -q 'Smoke Co' \
	|| fail "GET /api/jobs does not list Smoke Co"

# Backups: the command writes into the bind-mounted ../landfallhq-backups.
docker compose exec -T app landfall backup smoke
ls ../landfallhq-backups/landfallhq-*-pre-smoke*.tgz >/dev/null 2>&1 \
	|| fail "no landfallhq-*-pre-smoke.tgz in ../landfallhq-backups"

echo "quickstart smoke passed"
