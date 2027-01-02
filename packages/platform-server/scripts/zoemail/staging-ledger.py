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
    # The V1 staging receipt covers the approved 203-migration deployment,
    # not a new V2 source candidate. Validate the full current manifest first,
    # then explicitly select the historical boundary (never accept unknown tails).
    require(names[203:] == [
        '20261230160000_zoemail_project_catalog',
        '20261231100000_zoeai_attempts',
        '20261231110000_zoeai_workspace',
        '20261231120000_payment_release_fence',
        '20270101000000_zoestorage_v1',
        '20270101010000_zoestorage_mail_grants',
        '20270101020000_zoestorage_original_inspection',
        '20270101030000_zoestorage_original_completion',
        '20270101040000_zoestorage_original_writes',
        '20270101050000_zoestorage_original_delivery',
        '20270101060000_zoestorage_mail_inventory',
        '20270101070000_zoestorage_catalog_reads',
        '20270101080000_zoestorage_thumbnail',
        '20270101090000_zoestorage_publication',
        '20270101100000_zoestorage_buffered',
        '20270101110000_zoestorage_retirement',
        '20270102000000_zoehosting_nonce',
        '20270102010000_zoehosting_authority',
        '20270102020000_zoehosting_command_scope',
        '20270102030000_zoehosting_database_binding_lock',
        '20270102040000_zoehosting_delegation',
        '20270102050000_zoemail_activation',
        '20270102060000_zoemail_directory',
        '20270102070000_mail_plan_fence',
        '20270102080000_mail_runtime_order',
    ],
            'Review post-V1 migration boundary')
    names = names[:203]
    checks = {name: bootstrap['digest'](files[name + '/migration.sql']) for name in names}
    pending = names[191:]
    require(names[190] == '20261229090000_payment_fence' and pending == [
        '20261229120000_zoemail_foundation',
        '20261229130000_platform_business_access',
        '20261229140000_zoemail_business_inbox',
        '20261229150000_zoemail_applications',
        '20261229160000_zoemail_studio',
        '20261229170000_zoemail_marketing',
        '20261229180000_zoemail_campaigns',
        '20261229190000_zoemail_media_ready',
        '20261230120000_zoemail_project_and_browser_authority',
        '20261230130000_zoemail_private_payload_refs',
        '20261230140000_zoemail_submission_archive',
        '20261230150000_zoemail_publication_and_delivery',
    ], 'Review candidate migration boundary')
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
    require(phase in ('before', 'baseline', 'after'), 'Unknown phase')
    missing = pending if phase == 'before' else pending[11:] if phase == 'baseline' else []
    completed = set(checks) - set(missing)
    expected = Counter((name, 't', 'f') for name in completed)
    expected[(historical, 'f', 't')] = 1
    require(observed == expected, 'Unexpected migration set, duplicate, failed or rolled-back entry; stop and review')
    return len(completed), missing


def self_test(checks, pending, historical):
    system_id = '1234567890123456789'
    def report(phase):
        completed = sorted(set(checks) - (set(pending) if phase == 'before' else set(pending[11:]) if phase == 'baseline' else set()))
        rows = [f'{name}|{checks[name]}|t|f' for name in completed]
        rows.append(f'{historical}|{checks[historical]}|f|t')
        return '\n'.join([HEADER, 'DATABASE_CONTAINER=/zoeskoul-postgres17 STATUS=running',
                          'BEGIN', 'PostgreSQL 17.12 (fixture)', system_id, str(len(rows)),
                          *rows, 'COMMIT', MARKER])
    before = report('before')
    assert verify(before, system_id, 'before', checks, pending, historical)[0] == 191
    assert verify(report('after'), system_id, 'after', checks, pending, historical)[0] == 203
    assert verify(report('baseline'), system_id, 'baseline', checks, pending, historical)[0] == 202
    for phase in ['before','after']:
        try: verify(report('baseline'), system_id, phase, checks, pending, historical)
        except ValueError: continue
        raise AssertionError('Stale baseline receipt')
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
    print('STAGING_LEDGER_SELF_TEST=PASS (3 accepted, 10 rejected)')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--self-test', action='store_true')
    group.add_argument('--report', type=Path)
    parser.add_argument('--expected-system-id')
    parser.add_argument('--phase', choices=['before', 'baseline', 'after'], default='before')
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
