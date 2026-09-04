FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
RUN python3 -m venv .venv \
  && .venv/bin/pip install --no-cache-dir recipe-scrapers==15.11.0
COPY server.js recipe_import.py ./
COPY public ./public
RUN useradd --create-home --uid 10001 appuser \
  && mkdir /app/data \
  && chown -R appuser:appuser /app
USER appuser
EXPOSE 4173
CMD ["npm", "start"]
