# Shared-hosting stand-in for the ZIP update e2e (tools/e2e-zip-update.sh):
# stock PHP + Apache, .htaccess active, the release tree as document root.
# A second vhost serves the release feed over HTTPS as updates.test, signed by
# a throwaway CA the container trusts (the updater only fetches HTTPS).
FROM php:8.3-apache-bookworm

# 0 builds a SQLite-only host (no pdo_mysql): the installer must still pass
# its requirements there. MODE=release installs older releases that asked for
# pdo_mysql up front, so it keeps the default.
ARG WITH_PDO_MYSQL=1

# pdo_sqlite and mbstring are built into the base image.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libzip-dev libicu-dev libgmp-dev ca-certificates \
    && docker-php-ext-install zip intl gmp bcmath \
    && if [ "$WITH_PDO_MYSQL" = 1 ]; then docker-php-ext-install pdo_mysql; fi \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

RUN a2enmod rewrite headers expires mime dir env setenvif deflate ssl \
    && sed -ri 's!AllowOverride None!AllowOverride All!g' /etc/apache2/apache2.conf \
    && printf 'upload_max_filesize=32M\npost_max_size=32M\nmemory_limit=512M\n' > /usr/local/etc/php/conf.d/e2e.ini

COPY updates-vhost.conf /etc/apache2/sites-available/updates.conf
COPY entrypoint.sh /usr/local/bin/zip-update-e2e-entrypoint
RUN chmod 755 /usr/local/bin/zip-update-e2e-entrypoint && a2ensite updates

ENTRYPOINT ["zip-update-e2e-entrypoint"]
CMD ["apache2-foreground"]
