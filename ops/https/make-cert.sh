#!/bin/sh
# Local TLS certificate for the compose "https" profile (ops/https/nginx.conf).
# Makes a private CA and a certificate for localhost / 127.0.0.1 signed by it,
# in ops/https/certs (git- and docker-ignored). Nothing leaves this machine:
# no ACME, no public CA, no real domain.
#
#   sh ops/https/make-cert.sh            # once; keeps existing files
#   curl --cacert ops/https/certs/ca.crt https://localhost:8443/api/health
#
# Trusting ca.crt in a browser is optional and up to you; remove it again
# when done. The CA key is only used here and can be deleted afterwards.
set -eu
dir="$(cd "$(dirname "$0")" && pwd)/certs"
mkdir -p "$dir"
chmod 700 "$dir"
cd "$dir"
if [ -f server.crt ] && [ -f server.key ]; then
  echo "ops/https/certs already has server.crt and server.key; delete them to make new ones."
  exit 0
fi
umask 077
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -sha256 \
  -subj "/CN=Safiri local test CA" -keyout ca.key -out ca.crt \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -sha256 -subj "/CN=localhost" \
  -keyout server.key -out server.csr 2>/dev/null
printf '%s\n' "subjectAltName=DNS:localhost,IP:127.0.0.1" "basicConstraints=CA:FALSE" \
  "keyUsage=critical,digitalSignature,keyEncipherment" "extendedKeyUsage=serverAuth" > server.ext
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -days 30 -sha256 -extfile server.ext -out server.crt 2>/dev/null
rm -f server.csr server.ext ca.srl
# The nginx master process (root in the container) reads the key.
chmod 644 server.crt ca.crt
chmod 600 server.key ca.key
echo "Wrote ops/https/certs/{ca.crt,ca.key,server.crt,server.key} (valid 30 days, localhost and 127.0.0.1)."
