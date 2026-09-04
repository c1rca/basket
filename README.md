# Basket

A small, shared grocery list with fast add/complete controls, suggestions based on prior items, and an optional recipe-link importer. Recipe ingredients are reviewed before adding; quantities and preparation notes stay as secondary list detail while suggestions learn only the grocery name.

<p align="center">
  <img src="docs/basket-mobile.png?v=28b8b31" alt="Basket in dark mode on mobile showing usual grocery suggestions and a mixed checked and unchecked shopping list" width="390">
</p>

## Run with Docker Compose

```bash
cp .env.example .env
# Optionally set HOUSEHOLD_INITIALS=Sam,Jordan (or leave it blank)
docker compose up -d --build
```

Open http://localhost:4187.

Basket stores its list and suggestion history in the named Docker volume `basket-data`. This volume is deliberately not part of the repository. To stop the app without deleting your data:

```bash
docker compose down
```

To remove all local Basket data as well:

```bash
docker compose down -v
```

## Backup and restore

Back up the JSON file from the host location where Basket stores it. The command copies the file without modifying it, restricts both output files to the owner, and writes a SHA-256 manifest. Store the resulting JSON and `.sha256` file outside the application checkout.

```bash
./scripts/backup-data.sh /path/to/grocery.json /secure/path/to/backups
sha256sum -c /secure/path/to/backups/grocery-YYYYMMDD-HHMMSS.json.sha256
```

For a Compose deployment, first copy the current file from the service to a private host location, then invoke the backup command against that copy:

```bash
umask 077
mkdir -p ./private-backup-staging
docker compose cp basket:/app/data/grocery.json ./private-backup-staging/grocery.json
./scripts/backup-data.sh ./private-backup-staging/grocery.json /secure/path/to/backups
rm -f ./private-backup-staging/grocery.json
```

To restore, verify the selected snapshot first. Stop Basket before replacing its data; never use `docker compose down -v`, which removes the data volume. For Compose, copy the verified snapshot into the stopped service's volume and then start only Basket:

```bash
sha256sum -c /secure/path/to/backups/grocery-YYYYMMDD-HHMMSS.json.sha256
docker compose stop basket
docker compose cp /secure/path/to/backups/grocery-YYYYMMDD-HHMMSS.json basket:/app/data/grocery.json
docker compose up -d basket
```

Keep the previous verified backup until the restored service has passed `/healthz` and its list data has been checked. The service must be stopped during restore to avoid replacing a file while it is being written.

## Local development

Requires Node.js 20+ and Python 3 with `venv` support.

```bash
python3 -m venv .venv
.venv/bin/pip install --require-hashes -r requirements.lock
PORT=4187 DATA_FILE=./data/grocery.json HOUSEHOLD_INITIALS='Sam,Jordan' npm run dev
```

`requirements.lock` pins and hashes the full Python dependency graph. When intentionally updating the direct importer dependency, update `requirements.in`, regenerate the lock with `uv pip compile --generate-hashes --output-file requirements.lock requirements.in`, and review both files.

The recipe importer uses the same `recipe-scrapers` library family as Tandoor. It accepts public HTTP(S) links only and always shows a review step before changing the list.

## Checks

```bash
npm run check
docker compose config
```

## Instance configuration

`HOUSEHOLD_INITIALS` is optional and is read from the local `.env` file by Docker Compose. It is never hard-coded in the app and `.env` is ignored by Git. Use comma-separated names; Basket displays their initials in the header. Leave it blank to hide the avatars.

## Optional passkey authentication

Basket starts with `AUTH_MODE=off`, so an existing private deployment keeps anonymous access until passkeys are explicitly enabled. For a public deployment, use an HTTPS origin and make the WebAuthn RP ID exactly its hostname. Create the bootstrap secret outside the checkout with owner-only permissions; do not place its value in `.env`, Compose files, shell history, backups, or Git. The container runs as UID/GID `10001`, so a mode-`0600` bind-mounted token must be owned by that account.

```bash
umask 077
mkdir -p /secure/path/basket
openssl rand -hex 32 > /secure/path/basket/bootstrap-token
sudo chown 10001:10001 /secure/path/basket/bootstrap-token
chmod 600 /secure/path/basket/bootstrap-token
```

Set these values in the ignored local `.env` file (replace the example domain):

```dotenv
AUTH_MODE=passkey
PUBLIC_ORIGIN=https://basket.example.com
WEBAUTHN_RP_ID=basket.example.com
BOOTSTRAP_TOKEN_FILE=/secure/path/basket/bootstrap-token
```

Then start only the service with `docker compose up -d --build basket` and open the exact `PUBLIC_ORIGIN`. The first enrollment asks for the bootstrap token and creates the first passkey; subsequent enrollment attempts are rejected. Keep `BOOTSTRAP_TOKEN_FILE` present and mode `0600` while passkey mode is enabled because startup fails closed without it. Never remove the secret until passkey mode is disabled and the service has been safely stopped; do not reuse it for another instance. The browser session cookie is `Secure`, `HttpOnly`, and `SameSite=Strict`, so HTTPS termination must preserve the original public origin.

## Repository safety

The `.gitignore` and `.dockerignore` exclude runtime grocery data, local environment files, virtual environments, dependencies, logs, backups, plans, and Hermes/session artifacts. Do not force-add ignored files.
