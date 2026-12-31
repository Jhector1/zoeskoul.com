#!/bin/sh
set -eu
install -d -m 0755 /usr/share/keyrings
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/keyrings/zoebuild-pgdg.asc
test "$(gpg --batch --show-keys --with-colons /usr/share/keyrings/zoebuild-pgdg.asc | awk -F: '$1=="fpr" {print $10; exit}')" = B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8
printf '%s\n' 'Types: deb' 'URIs: https://apt.postgresql.org/pub/repos/apt' 'Suites: bookworm-pgdg' 'Components: main' 'Signed-By: /usr/share/keyrings/zoebuild-pgdg.asc B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8' > /etc/apt/sources.list.d/zoebuild-pgdg.sources
apt-get update
PG_MAJOR="$(python3 -c 'import json; p=json.load(open("/tmp/zoe-postgres-policy.json")); assert type(p["targetMajor"]) is int and 10 <= p["targetMajor"] <= 99; print(p["targetMajor"])')"
apt-get install -y --no-install-recommends "postgresql-client-$PG_MAJOR"
"/usr/lib/postgresql/$PG_MAJOR/bin/pg_dump" --version
"/usr/lib/postgresql/$PG_MAJOR/bin/pg_restore" --version
