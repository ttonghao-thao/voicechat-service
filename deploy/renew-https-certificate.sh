#!/bin/sh
set -eu

cd "$(dirname -- "$0")/.."
reload_marker=state/acme-webroot/.voicechat-reload

# Certbot only runs the deploy hook after issuing a replacement certificate.
renew_status=0
docker compose --env-file .env run --rm --no-deps --entrypoint /bin/sh certbot -ec '
    exec certbot renew --quiet --no-random-sleep-on-renew --cert-name "$WEB_TLS_CERT_NAME" \
        --deploy-hook "touch /var/www/letsencrypt/.voicechat-reload"
' || renew_status=$?

# Keep a pending reload after a failure so the next timer run can retry it.
if [ -f "$reload_marker" ]; then
    docker compose --env-file .env --profile https exec -T https nginx -t
    docker compose --env-file .env --profile https exec -T https nginx -s reload
    unlink "$reload_marker"
fi

exit "$renew_status"
