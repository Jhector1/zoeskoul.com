#!/usr/bin/env python3
"""Offline verification of the shared V20 PostgreSQL 17 staging ledger.

Consumes the read-only integration report; never connects to a database,
changes a ledger, grants access, or runs migrations. Reuse the canonical
bootstrap manifest (including its historical migration name/checksum rules).
"""
import argparse
from collections import Counter
from pathlib import Path
import re
import runpy
import sys

ROOT = Path(__file__).resolve().parents[4]
HEADER = '===== CORRECTED DATABASE MIGRATION LEDGER ====='
MARKER = 'EXISTING_DATABASE_LEDGER=PASS'
ROW = re.compile(r'([0-9]{14}_[^|]+)\|([0-9a-f]{64})\|([tf])\|([tf])')


def require(ok, message):
    if not ok:
        raise ValueError(message)


def canonical():
    bootstrap = runpy.run_path(str(ROOT / 'packages/db/scripts/bootstrap-fresh-database.py'))
    files, names = bootstrap['migrations'](ROOT / 'packages/db')
    checks = {name: bootstrap['digest'](files[name + '/migration.sql']) for name in names}
    pending = names[-8:]
    require(len(names) == 199 and pending[0] == '20261229120000_zoemail_foundation'
            and pending[-1] == '20261229190000_zoemail_media_ready', 'Review candidate migration boundary')
    return checks, pending, bootstrap['FAILED']


def verify(report, system_id, phase, checks, pending, historical):
    require(re.fullmatch(r'[0-9]{16,20}', system_id), 'Expected staging cluster ID required')
    sections = report.split(HEADER)
    require(len(sections) >= 2, 'Missing corrected ledger section')
    lines = [line.strip() for line in sections[-1].strip().splitlines() if line.strip()]
    require(len(lines) >= 7 and lines[0] == 'DATABASE_CONTAINER=/zoeskoul-postgres17 STATUS=running'
            and lines[1] == 'BEGIN' and re.match(r'^PostgreSQL 17\.', lines[2])
            and lines[3] == system_id and lines[-2:] == ['COMMIT', MARKER],
            'Staging database identity or ledger envelope mismatch')
    require(lines[4].isdigit() and int(lines[4]) == len(lines[5:-2]), 'Incomplete ledger')
    observed = Counter()
    for line in lines[5:-2]:
        match = ROW.fullmatch(line)
        require(match, 'Malformed migration ledger row')
        name, checksum, finished, rolled_back = match.groups()
        require(checks.get(name) == checksum, f'Unknown migration or checksum mismatch: {name}')
        observed[(name, finished, rolled_back)] += 1
    completed = set(checks) - (set(pending) if phase == 'before' else set())
    expected = Counter((name, 't', 'f') for name in completed)
    expected[(historical, 'f', 't')] = 1
    require(observed == expected, 'Unexpected migration set, duplicate, failed or rolled-back entry; stop and review')
    return len(completed), pending if phase == 'before' else []


def self_test(checks, pending, historical):
    system_id = '1234567890123456789'
    def report(phase):
        completed = sorted(set(checks) - (set(pending) if phase == 'before' else set()))
        rows = [f'{name}|{checks[name]}|t|f' for name in completed]
        rows.append(f'{historical}|{checks[historical]}|f|t')
        return '\n'.join([HEADER, 'DATABASE_CONTAINER=/zoeskoul-postgres17 STATUS=running',
                          'BEGIN', 'PostgreSQL 17.12 (fixture)', system_id, str(len(rows)),
                          *rows, 'COMMIT', MARKER])
    before = report('before')
    assert verify(before, system_id, 'before', checks, pending, historical)[0] == 191
    assert verify(report('after'), system_id, 'after', checks, pending, historical)[0] == 199
    invalid = [before.replace(system_id, '9999999999999999999', 1),
               before.replace('PostgreSQL 17.', 'PostgreSQL 18.', 1),
               before.replace(MARKER, 'FAIL'),
               before.replace('|t|f', '|f|f', 1),
               before.replace(next(iter(checks.values())), '0' * 64, 1),
               before.replace('\n192\n', '\n191\n', 1),
               before.replace('|f|t', '|t|f', 1), report('after')]
    for bad in invalid:
        try:
            verify(bad, system_id, 'before', checks, pending, historical)
        except ValueError:
            continue
        raise AssertionError('Invalid ledger was accepted')
    print('STAGING_LEDGER_SELF_TEST=PASS (2 accepted, 8 rejected)')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--self-test', action='store_true')
    group.add_argument('--report', type=Path)
    parser.add_argument('--expected-system-id')
    parser.add_argument('--phase', choices=['before', 'after'], default='before')
    args = parser.parse_args()
    checks, pending, historical = canonical()
    if args.self_test:
        self_test(checks, pending, historical)
        return
    require(args.expected_system_id is not None, 'Provide --expected-system-id')
    completed, missing = verify(args.report.read_text(), args.expected_system_id, args.phase, checks, pending, historical)
    print(f'EXISTING_SUCCESSFUL_MIGRATIONS={completed}')
    print('HISTORICAL_ROLLBACK_RECORDS=1')
    print('MIGRATION_CHECKSUM_MISMATCHES=0')
    for name in missing:
        print('PENDING_MIGRATION=' + name)
    print('STAGING_LEDGER=PASS (offline evidence; no database changes)')


if __name__ == '__main__':
    try:
        main()
    except (ValueError, RuntimeError) as error:
        print('STAGING_LEDGER_REFUSED=' + str(error), file=sys.stderr)
        sys.exit(1)
