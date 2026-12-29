"""Admission of the V20 five-image build. Never issues ordinary release receipts."""

import json
from pathlib import Path
from coordinated_contracts import CANDIDATE_EXPECTED
from coordinated_evidence import unique
import tempfile

import release_build as build
import release_preflight as preflight
from release_build import need

REVISION = '43257ab4e83634aa64b54c17fed819cbf3ffa6aa'
ROOT = Path(__file__).resolve().parents[5]
STEPS = (
    'Verify committed source',
    'Test coordinated production selection and receipt',
    build.APP_STEP,
    build.SIGNER_STEP,
    build.WEB_STEP,
    'Build isolated Accounts candidate',
    'Verify isolated Accounts candidate',
    'Build isolated Payment candidate locally',
    'Verify isolated Payment image before publication',
    'Publish tested Payment candidate and record digest',
    'Verify and record image digests',
    build.COORDINATED_CANDIDATE_STEP,
    'Upload coordinated production candidate (build only)',
)


def source(c):
    build.check_origin(c)
    head = c.git('rev-parse', 'HEAD')
    need(
        build.SHA.fullmatch(head)
        and c.git('branch', '--show-current') == 'main'
        and not c.git('status', '--porcelain')
        and build.remote_head(c, 'main') == head,
        'COORDINATED_CLEAN_MAIN_REQUIRED',
    )
    c.run(['git', 'merge-base', '--is-ancestor', REVISION, head])
    changes = c.paths('diff', '--no-renames', '--name-only', '-z', REVISION, head, '--')
    need(
        all(preflight.deployment_tooling_path(name) and '/recovery-evidence/' not in name for name in changes),
        'COORDINATED_PRODUCT_DRIFT',
    )
    return head


def verify_run(row, rid, attempt):
    need(
        build.validate_run(row, REVISION, 'main') == rid
        and row['status'] == 'completed'
        and row['conclusion'] == 'success'
        and type(attempt) is int
        and attempt > 0
        and row['attempt'] == attempt,
        'COORDINATED_RUN_MISMATCH',
    )
    jobs = {j['name']: j for j in row['jobs']}
    need(
        len(jobs) == len(row['jobs'])
        and {'selection', 'images'} <= jobs.keys()
        and all(
            j['conclusion'] == ('success' if name in ('selection', 'images') else 'skipped')
            for name, j in jobs.items()
        ),
        'COORDINATED_JOB_SCOPE',
    )
    steps = jobs['images']['steps']
    by_name = {s['name']: s['conclusion'] for s in steps}
    need(
        len(by_name) == len(steps) and all(by_name.get(k) == 'success' for k in STEPS),
        'COORDINATED_ACCEPTANCE_STEPS',
    )


def verify_artifact(doc, rid, attempt):
    need(
        json.dumps(doc, sort_keys=True) == json.dumps(CANDIDATE_EXPECTED, sort_keys=True)
        and rid == doc['run_id']
        and attempt == doc['run_attempt'],
        'COORDINATED_ARTIFACT_DRIFT',
    )
    return doc


def review(c, rid, attempt):
    head = source(c)
    need(
        build.RUN.fullmatch(rid)
        and any(str(r['databaseId']) == rid for r in build.run_list(c, REVISION, 'main')),
        'COORDINATED_WRONG_WORKFLOW',
    )

    def run():
        row = json.loads(c.gh('run', 'view', rid, '--json', build.RUN_FIELDS + ',attempt,jobs', capture=True))
        verify_run(row, rid, attempt)

    run()
    with tempfile.TemporaryDirectory() as directory:
        c.gh(
            'run',
            'download',
            rid,
            '--name',
            f'coordinated-production-{REVISION}-{attempt}',
            '--dir',
            directory,
            capture=True,
        )
        path = Path(directory) / 'coordinated-production-candidate.json'
        need(
            list(Path(directory).iterdir()) == [path]
            and path.is_file()
            and not path.is_symlink()
            and path.stat().st_size <= 65536,
            'COORDINATED_ARTIFACT_SCOPE',
        )
        raw = path.read_bytes()
    result = verify_artifact(json.loads(raw, object_pairs_hook=unique), rid, attempt)
    run()
    need(source(c) == head, 'COORDINATED_TOOLING_DRIFT')
    return dict(candidate=result, artifact_sha256=build.sha(raw), tooling_revision=head)


def package(c, output):
    import zipfile
    import coordinated_evidence as evidence
    import application_update
    import deploy
    from coordinated_contracts import RECEIPT_PATHS

    result = review(c, CANDIDATE_EXPECTED['run_id'], CANDIDATE_EXPECTED['run_attempt'])
    result['local_backup'] = evidence.local_backup(Path(RECEIPT_PATHS['V20E16']).parent)
    result['local_cipher'] = evidence.CIPHER
    result['inventory'] = application_update.git_migration_inventory(c.root, REVISION)
    result['scripts'] = {
        n: c.run(['git', 'show', REVISION + ':apps/payment/scripts/' + n + '.sql'], capture=True).decode()
        for n in ('roles', 'audit-roles', 'preflight', 'postflight')
    }
    modules = (
        'coordinated_activation',
        'coordinated_services',
        'coordinated_evidence',
        'coordinated_fence',
        'coordinated_journal',
        'coordinated_contracts',
        'coordinated_database',
        'coordinated_host_review',
        'deploy',
        'checks',
        'catalog',
        'cutover_operations',
        'activation',
        'migration_authority',
        'rehearsal',
        'runner_admission',
    )
    files = {n + '.py': Path(__file__).with_name(n + '.py') for n in modules}
    files['image_retention.py'] = deploy.retention_source()
    with zipfile.ZipFile(output, 'x', compression=zipfile.ZIP_DEFLATED) as z:
        for name, path in files.items():
            data = c.run(
                ['git', 'show', result['tooling_revision'] + ':' + str(path.relative_to(c.root))], capture=True
            )
            need(data == path.read_bytes(), 'TOOL_BYTES')
            z.writestr(name, data)
        z.writestr('bundle.json', json.dumps(result, sort_keys=True))
        z.writestr('__main__.py', 'import coordinated_activation as a\na.cli()\n')
    need(source(c) == result['tooling_revision'], 'PACKAGE_DRIFT')
    print('BUNDLE_SHA256=' + build.sha(output.read_bytes()))


def main():
    import argparse
    import os
    from coordinated_evidence import verify_offhost

    os.umask(0o077)
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest='action', required=True)
    sub.add_parser('bundle').add_argument('output', type=Path)
    check = sub.add_parser('verify-backup')
    check.add_argument('snapshot', type=Path)
    check.add_argument('--identity', required=True, type=Path)
    check.add_argument('--plan', required=True)
    check.add_argument('--cipher', required=True)
    args = p.parse_args()
    if args.action == 'bundle':
        package(build.Commands(ROOT), args.output)
    else:
        print(verify_offhost(args.snapshot, args.identity, args.plan, args.cipher))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        import sys

        print('COORDINATED_LOCAL_BLOCKED=' + type(exc).__name__, file=sys.stderr)
        sys.exit(1)
