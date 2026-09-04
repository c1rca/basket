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

## Repository safety

The `.gitignore` and `.dockerignore` exclude runtime grocery data, local environment files, virtual environments, dependencies, logs, backups, plans, and Hermes/session artifacts. Do not force-add ignored files.
