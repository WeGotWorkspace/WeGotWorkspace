# IMAP test server for API contract tests (Epic #401). Not for production:
# fixed test passwords, a self-signed certificate, and mailboxes reseeded
# from seed.sh on every start. See packages/api/docs/mail/imap-test-server.md.
FROM debian:bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends dovecot-imapd openssl ca-certificates python3 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 5000 vmail \
    && useradd --system --uid 5000 --gid vmail --home-dir /srv/mail --no-create-home vmail \
    && mkdir -p /etc/dovecot/tls \
    && openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
        -subj "/CN=imap.wgw.test" \
        -addext "subjectAltName=DNS:imap.wgw.test,DNS:localhost,IP:127.0.0.1" \
        -keyout /etc/dovecot/tls/key.pem -out /etc/dovecot/tls/cert.pem \
    && chmod 0600 /etc/dovecot/tls/key.pem

COPY dovecot.conf /etc/dovecot/dovecot.conf
COPY users /etc/dovecot/users
COPY seed.sh /usr/local/bin/wgw-imap-seed
COPY entrypoint.sh /usr/local/bin/wgw-imap-entrypoint
COPY smtp-relay.py /usr/local/bin/wgw-smtp-relay
RUN chmod 0755 /usr/local/bin/wgw-imap-seed /usr/local/bin/wgw-imap-entrypoint /usr/local/bin/wgw-smtp-relay \
    && doveconf -n > /dev/null

EXPOSE 143 465 993

HEALTHCHECK --interval=2s --timeout=3s --retries=30 \
    CMD bash -c 'exec 3<>/dev/tcp/127.0.0.1/143 && head -c 4 <&3 | grep -q "^\* OK"'

ENTRYPOINT ["/usr/local/bin/wgw-imap-entrypoint"]
