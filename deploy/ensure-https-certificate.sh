#!/bin/sh
set -eu
cd "$(dirname -- "$0")/.."

compose() {
    docker compose --env-file .env "$@"
}

# Read the values with the same dotenv interpolation as the Compose mounts.
if ! configuration=$(compose config --environment); then
    echo "The certificate setup requires Compose with config --environment support." >&2
    exit 2
fi
value() {
    printf '%s\n' "$configuration" | sed -n "s/^$1=//p"
}

certbot_dir=$(value WEB_TLS_CERTBOT_DIR)
certbot_dir=${certbot_dir:-/etc/letsencrypt}
cert_name=$(value WEB_TLS_CERT_NAME)
cert_name=${cert_name:-voicechat}
public_ip=$(value WEB_TLS_PUBLIC_IP)
public_ip=${public_ip:-$cert_name}
email=$(value WEB_TLS_EMAIL)
shared_webroot=$(value VOICECHAT_ACME_WEBROOT)
unset configuration

case "$certbot_dir" in /*) ;; *) echo "WEB_TLS_CERTBOT_DIR must be absolute." >&2; exit 2 ;; esac
case "$cert_name" in ''|.|..|*[!A-Za-z0-9._-]*) echo "Set WEB_TLS_CERT_NAME to a valid lineage name." >&2; exit 2 ;; esac
if ! printf '%s\n' "$public_ip" | awk -F. 'NF != 4 {exit 1} {for(i=1;i<=4;i++) if ($i !~ /^[0-9]+$/ || $i > 255) exit 1}'; then
    echo "Set WEB_TLS_PUBLIC_IP to the public IPv4 address." >&2
    exit 2
fi

cert="$certbot_dir/live/$cert_name/fullchain.pem"
key="$certbot_dir/live/$cert_name/privkey.pem"
usable() {
    test -r "$cert" && test -r "$key" &&
        openssl x509 -in "$cert" -noout -checkend 172800 >/dev/null 2>&1 &&
        openssl verify -purpose sslserver -verify_ip "$public_ip" -untrusted "$cert" "$cert" >/dev/null 2>&1 &&
        cert_key=$(openssl x509 -in "$cert" -pubkey -noout) &&
        private_key=$(openssl pkey -in "$key" -passin pass: -pubout) &&
        test "$cert_key" = "$private_key"
}

install -d -m 0755 state/acme-webroot
if [ -z "$shared_webroot" ]; then
    install -d -m 0755 state/acme-webroot/.well-known state/acme-webroot/.well-known/acme-challenge
    compose up -d acme
elif [ ! -d "$shared_webroot" ] || [ "${shared_webroot#/}" = "$shared_webroot" ]; then
    echo "VOICECHAT_ACME_WEBROOT must be an existing absolute directory." >&2
    exit 2
fi

if usable; then
    printf 'Reusing certificate for %s (%s).\n' "$public_ip" "$cert_name"
    exit 0
fi

test -d "$certbot_dir" || install -d -m 0700 "$certbot_dir"
set -- certonly --non-interactive --agree-tos --webroot -w /var/www/letsencrypt \
    --preferred-profile shortlived --cert-name "$cert_name" --ip-address "$public_ip" --force-renewal
if [ -n "$email" ]; then
    set -- "$@" --email "$email"
else
    set -- "$@" --register-unsafely-without-email
fi
compose run --rm --no-deps certbot "$@"
if ! usable; then
    echo "Certificate verification failed. Check the configured lineage, IP SAN, trust chain and key." >&2
    exit 1
fi
sh deploy/renew-https-certificate.sh --reload-only
printf 'Certificate ready for %s (%s).\n' "$public_ip" "$cert_name"
