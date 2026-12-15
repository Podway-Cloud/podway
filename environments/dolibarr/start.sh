#!/bin/bash
# The dolibarr container's entrypoint: upstream's own docker-run.sh, with two Podway rules around it.
# 1. Upgrades migrate. The image only installs or migrates the database when documents/install.lock is
#    ABSENT, and the lock shuts install.php. So when the image version differs from the one that last
#    served this data, drop the lock here, BEFORE Apache runs: the image migrates, re-creates the lock,
#    and only then starts Apache. A stranger never sees install.php in that window (nothing is listening).
# 2. Never serve without the lock: if the entrypoint finished and there is still no install.lock, exit
#    instead of starting Apache (the container fails health, and safe-upgrade rolls back).
set -e
D=/var/www/documents
if [ -f "$D/install.lock" ] && [ -f "$D/.podway-version" ] && [ "$(cat "$D/.podway-version")" != "$DOLI_VERSION" ]; then
  echo "podway: image $DOLI_VERSION, data last served by $(cat "$D/.podway-version"): the image migrates the database"
  rm -f "$D/install.lock"
fi
exec docker-run.sh bash -c '
  [ -f /var/www/documents/install.lock ] || { echo "podway: no install.lock after the entrypoint, refusing to serve"; exit 1; }
  echo "$DOLI_VERSION" > /var/www/documents/.podway-version
  exec apache2-foreground'
