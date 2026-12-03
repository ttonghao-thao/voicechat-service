#!/bin/sh
set -eu

cd "$(dirname -- "$0")/.."

compose() {
    docker compose --env-file .env --profile https "$@"
}

reload_marker=state/acme-webroot/.voicechat-reload

renew_status=0
case "${1:-}" in
    '')
        # Certbot only runs the deploy hook after issuing a replacement certificate.
        compose run --rm --no-deps --entrypoint /bin/sh certbot -ec '
            exec certbot renew --quiet --no-random-sleep-on-renew --cert-name "$WEB_TLS_CERT_NAME" \
                --deploy-hook "touch /voicechat-state/.voicechat-reload"
        ' || renew_status=$?
        ;;
    --reload-only)
        touch "$reload_marker"
        ;;
    *) echo "Usage: $0 [--reload-only]" >&2; exit 2 ;;
esac

# Keep a pending reload after a failure so the next timer run can retry it.
if [ -f "$reload_marker" ]; then
    running=$(compose ps -q --status running https)
    if [ -n "$running" ]; then
        compose exec -T https nginx -t
        compose exec -T https nginx -s reload
        unlink "$reload_marker"
    fi
fi

exit "$renew_status"
