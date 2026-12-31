"""Host-side, single-use coordinated activation journal under deployment.lock."""

from contextlib import contextmanager
import json
import os
import re
import stat

import deploy as engine
from deploy import require as need


def digest(value):
    return engine.sha(json.dumps(value, sort_keys=True, separators=(',', ':'), allow_nan=False).encode())


def private(path, directory=False):
    info = path.lstat()
    need(
        (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
        and info.st_uid == os.geteuid()
        and not info.st_mode & 0o077
        and path.resolve() == path,
        'COORDINATED_UNSAFE_STATE',
    )


@contextmanager
def exclusive(base):
    st = base.lstat()
    need(
        stat.S_ISDIR(st.st_mode)
        and not st.st_mode & 0o022
        and st.st_uid == os.geteuid()
        and base.resolve() == base,
        'COORDINATED_UNSAFE_BASE',
    )
    fd = engine.lock(base / 'deployment.lock')
    try:
        directory = base / 'accounts-payment-v20e21'
        directory.mkdir(mode=0o700, exist_ok=True)
        private(directory, True)
        parent = os.open(base, os.O_DIRECTORY)
        try:
            os.fsync(parent)
        finally:
            os.close(parent)
        yield directory
    finally:
        os.close(fd)


def local_image_retirement(directory):
    """Separate local-residency retirement; never a canonical closure."""
    return directory / 'image-residency-retirement.json'


class Journal:
    """One plan per cutover. A torn write leaves either durable intent or completion."""

    def __init__(self, directory, phases, filename='journal.json'):
        self.path = directory / filename
        self.phases = tuple(phases)
        need(phases and len(set(phases)) == len(phases), 'COORDINATED_PHASES')
        self.doc = None
        if os.path.lexists(self.path):
            private(self.path)
            from coordinated_evidence import read

            data = read(self.path)
            checksum = data.pop('checksum')
            need(
                checksum == digest(data)
                and data['schema'] == 1
                and data['plan_hash'] == digest(data['plan'])
                and data['phases'] == list(self.phases),
                'COORDINATED_JOURNAL_CORRUPT',
            )
            done = data['done']
            index = len(done)
            need(
                [r['phase'] for r in done] == list(self.phases[:index])
                and all(re.fullmatch('[a-f0-9]{64}', r['proof']) for r in done)
                and (
                    data['pending'] is None or index < len(phases) and data['pending']['phase'] == phases[index]
                ),
                'COORDINATED_JOURNAL_ORDER',
            )
            self.doc = data

    def save(self):
        engine.atomic(self.path, dict(self.doc, checksum=digest(self.doc)))

    def begin(self, plan, approval):
        need(self.doc is None, 'COORDINATED_RESUME_REQUIRED')
        need(approval == digest(plan), 'COORDINATED_PLAN_MISMATCH')
        self.doc = dict(
            schema=1,
            plan=plan,
            plan_hash=approval,
            phases=list(self.phases),
            started=engine.now(),
            done=[],
            pending=None,
        )
        self.save()

    def run(self, approval, host):
        need(self.doc and self.doc['plan_hash'] == approval, 'COORDINATED_NO_MATCHING_AUTHORIZATION')
        done = self.doc['done']
        while len(done) < len(self.phases):
            phase = self.phases[len(done)]
            intent = self.doc['pending']
            # Revalidate the completed prefix and dependencies on every iteration.
            host.guard(self.doc)
            if intent is None:
                intent = dict(phase=phase, started=engine.now(), before=host.before(phase))
                self.doc['pending'] = intent
                self.save()
            else:
                host.reconcile(intent)
            # Only an exact precondition may execute. An exact postcondition
            # covers lost acknowledgments. Unexpected partial states must stop.
            state = host.observe(intent)
            need(state in ('before', 'after'), 'COORDINATED_AMBIGUOUS_STATE')
            if state == 'before':
                host.apply(intent)
            need(host.observe(intent) == 'after', 'COORDINATED_UNVERIFIED_EFFECT')
            proof = host.verify(intent)
            need(proof, 'COORDINATED_MISSING_PROOF')
            done.append(
                dict(
                    phase=phase,
                    started=intent['started'],
                    finished=engine.now(),
                    proof=digest(proof),
                    before=intent['before'],
                    evidence=(
                        proof
                        if phase != 'offhost'
                        else (
                            {'cipher': proof['cipher'], 'hashes': proof['hashes']}
                            if isinstance(proof, dict)
                            else digest(proof)
                        )
                    ),
                )
            )
            self.doc['pending'] = None
            self.save()
        host.guard(self.doc)
        return self.status()

    def status(self):
        if not self.doc:
            return {'state': 'absent'}
        count = len(self.doc['done'])
        return {
            'plan_hash': self.doc['plan_hash'],
            'journal_hash': digest(self.doc),
            'completed': count,
            'state': 'complete' if count == len(self.phases) else 'forward-recovery',
            'pending': (self.doc['pending'] or {}).get('phase'),
            'next': self.phases[count] if count < len(self.phases) else None,
        }
