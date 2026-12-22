#!/bin/sh
set -eu
# Trust the throwaway CA, so PHP's HTTPS stream wrapper accepts updates.test.
cp /srv/tls/ca.pem /usr/local/share/ca-certificates/zip-update-e2e.crt
update-ca-certificates >/dev/null 2>&1
# Like a shared host: the web user owns the document root and its parent, so
# the installer can put the data directory and .env outside the tree.
chown -R www-data:www-data /var/www
exec docker-php-entrypoint "$@"
