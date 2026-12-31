#!/usr/bin/env python3
"""Canonical local toolchain and disposable Mail SQL rendering. No DB connections."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[3]
POLICY = ROOT / 'packages/app-config/postgres-policy.json'
MAIL = ROOT / 'packages/platform-server/scripts/zoemail'


def load_policy():
    p = json.loads(POLICY.read_text())
    major, active = p['targetMajor'], p['platform']['activeMajor']
    if (p['schemaVersion'] != 1 or type(major) is not int or type(active) is not int
            or not 10 <= active <= major <= 99 or p['platform']['database'] != 'zoeskoul'
            or p['platform']['port'] != 5432
            or any(not re.fullmatch(r'[a-z][a-z0-9-]+', p['platform'][k]) for k in ('activeHost', 'targetHost'))
            or len(set(p['requiredLocalTools'])) != len(p['requiredLocalTools'])
            or not {'postgres','initdb','pg_ctl','psql','pg_dump','pg_restore','createdb','pg_upgrade','pg_controldata'}.issubset(p['requiredLocalTools'])
            or any(not re.fullmatch(r'[a-z][a-z0-9_]+', t) for t in p['requiredLocalTools'])):
        raise ValueError('POSTGRES_POLICY_INVALID')
    return p


def verify_bin(directory, p=None):
    p = p or load_policy()
    d = Path(directory)
    if not d.is_absolute() or not d.is_dir():
        raise ValueError('POSTGRES_BIN_ABSOLUTE_REQUIRED')
    d = d.resolve(strict=True)
    for name in p['requiredLocalTools']:
        binary = d / name
        if not binary.is_file() or not os.access(binary, os.X_OK):
            raise ValueError('POSTGRES_BINARY_MISSING:' + name)
        version = subprocess.run([str(binary), '--version'], capture_output=True,
                                 text=True, check=True, timeout=10).stdout.strip()
        if not re.match(r'^' + re.escape(name) + r' \(PostgreSQL\) ' + str(p['targetMajor']) + r'\.[0-9]+(?:\s|$)', version):
            raise ValueError('POSTGRES_BINARY_MAJOR_MISMATCH:' + name)
    return d


def discover(p=None):
    p = p or load_policy()
    # Explicit operator configuration never silently falls back to another installation.
    explicit = os.environ.get('ZOE_POSTGRES_BIN')
    if explicit is not None:
        return verify_bin(explicit, p)
    major = p['targetMajor']
    candidates = [Path('/usr/local/opt') / f'postgresql@{major}' / 'bin',
                  Path('/opt/homebrew/opt') / f'postgresql@{major}' / 'bin',
                  Path('/Applications/Postgres.app/Contents/Versions') / str(major) / 'bin',
                  Path('/usr/lib/postgresql') / str(major) / 'bin']
    executable = shutil.which('postgres')
    if executable:
        candidates.insert(0, Path(executable).resolve().parent)
    for candidate in candidates:
        try:
            return verify_bin(candidate, p)
        except (OSError, ValueError, subprocess.SubprocessError):
            continue
    raise ValueError('POSTGRES_TARGET_TOOLCHAIN_NOT_FOUND')


def render_mail_fixture(kind, text=None, p=None):
    """Derive the fixture from the reviewed production SQL, never edit that SQL.

    Only the existing exact version predicate is replaced. The additional
    predicate requires a disposable fixture superuser, Unix socket, and private
    scratch directory. Cluster ID/role/business/authorization checks remain.
    This does NOT qualify the production activation controller for PG18.
    """
    p = p or load_policy()
    active, target = p['platform']['activeMajor'], p['targetMajor']
    if kind == 'provision':
        marker = f"current_setting('server_version_num')::int/10000<>{active} OR pg_is_in_recovery() OR"
        replacement = (f"current_setting('server_version_num')::int/10000<>{target} OR pg_is_in_recovery() OR\n"
                       "    session_user<>'fixture' OR current_database()<>'zoe_fresh_mail_test' OR\n"
                       "    inet_server_addr() IS NOT NULL OR\n"
                       "    current_setting('data_directory') !~ '^(/private)?/tmp/zoemail(-first)?\\.[A-Za-z0-9]{8}/db$' OR")
        source = MAIL / 'provision.sql'
    elif kind == 'listmonk':
        marker = f"current_setting('server_version_num')::int/10000={active}"
        replacement = (f"current_setting('server_version_num')::int/10000={target}\n"
                       " AND session_user=current_user AND current_user='fixture' AND inet_server_addr() IS NULL\n"
                       " AND current_setting('data_directory') ~ '^(/private)?/tmp/zoemail-list\\.[A-Za-z0-9]{8}/db$'")
        source = MAIL / 'listmonk-db.sql'
    else:
        raise ValueError('POSTGRES_FIXTURE_KIND_INVALID')
    if text is None:
        text = source.read_text()
    if text.count(marker) != 1:
        raise ValueError('POSTGRES_FIXTURE_SQL_CONTRACT_DRIFT:' + kind)
    return text.replace(marker, replacement, 1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='command', required=True)
    sub.add_parser('target-major')
    sub.add_parser('active-platform-major')
    sub.add_parser('discover')
    b = sub.add_parser('verify-bin'); b.add_argument('directory')
    r = sub.add_parser('render-mail-fixture'); r.add_argument('kind', choices=['provision','listmonk']); r.add_argument('--stdin', action='store_true')
    sub.add_parser('status')
    a = parser.parse_args(); p = load_policy()
    if a.command == 'target-major': print(p['targetMajor'])
    elif a.command == 'active-platform-major': print(p['platform']['activeMajor'])
    elif a.command == 'discover': print(discover(p))
    elif a.command == 'verify-bin': print(verify_bin(a.directory, p))
    elif a.command == 'render-mail-fixture': print(render_mail_fixture(a.kind, sys.stdin.read() if a.stdin else None, p), end='')
    else:
        print('POSTGRES_TARGET_MAJOR=' + str(p['targetMajor']))
        print('POSTGRES_ACTIVE_PLATFORM_MAJOR=' + str(p['platform']['activeMajor']))
        print('POSTGRES_ACTIVE_PLATFORM_HOST=' + p['platform']['activeHost'])
        print('POSTGRES_TARGET_PLATFORM_HOST=' + p['platform']['targetHost'])
        print('POSTGRES_TARGET_BIN=' + str(discover(p)))
        print('POSTGRES_POLICY_TOOLCHAIN=PASS')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        # No connection strings or inherited environment values in diagnostics.
        print('POSTGRES_POLICY_BLOCKED: ' + (str(error) if isinstance(error, ValueError) else type(error).__name__), file=sys.stderr)
        sys.exit(2)
