#!/usr/bin/env bash
# Create a private, checksummed snapshot of Basket's JSON data.
set -euo pipefail

source_file=${1:?usage: backup-data.sh SOURCE_JSON [BACKUP_DIRECTORY]}
backup_directory=${2:-./backups}

if [[ ! -f "$source_file" ]]; then
  printf 'Source data file is not a regular file: %s\n' "$source_file" >&2
  exit 1
fi

umask 077
mkdir -p -- "$backup_directory"
timestamp=$(date -u +%Y%m%d-%H%M%S)
backup_file="$backup_directory/grocery-$timestamp.json"
if [[ -e "$backup_file" ]]; then
  printf 'Refusing to overwrite existing backup: %s\n' "$backup_file" >&2
  exit 1
fi

temporary_file=$(mktemp "$backup_directory/.grocery-$timestamp.XXXXXX")
trap 'rm -f -- "$temporary_file"' EXIT
cp -- "$source_file" "$temporary_file"
chmod 600 -- "$temporary_file"
mv --no-clobber -- "$temporary_file" "$backup_file"
trap - EXIT
(
  cd -- "$backup_directory"
  sha256sum "$(basename -- "$backup_file")" > "$(basename -- "$backup_file").sha256"
)
chmod 600 -- "$backup_file.sha256"
printf '%s\n' "$backup_file"
