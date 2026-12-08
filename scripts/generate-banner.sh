#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="${TMPDIR:-/tmp}"
banner_maker="${BANNER_MAKER_DIR:-${tmp%/}/banner-maker}"

if ! command -v uvx >/dev/null 2>&1; then
  echo "uvx is required. Install uv from https://docs.astral.sh/uv/ and retry." >&2
  exit 1
fi

if [[ ! -d "$banner_maker" ]]; then
  git clone --depth 1 https://github.com/obarlik/banner-maker "$banner_maker"
fi

cd "$banner_maker"

uvx --from "$banner_maker" banner-maker \
  --title "PgBuddy" \
  --subtitle "Type-safe PostgreSQL queries for postgres.js, built on your Zod schemas." \
  --icon "$root/assets/icon.png" \
  --bg "#0f172a:#1e3a8a:diagonal" \
  --text "#f8fafc" \
  --accent "#fbbf24" \
  --pattern "dots:white:12" \
  --rounded "24" \
  --output "$root/assets/banner.png"

echo "Wrote $root/assets/banner.png"
