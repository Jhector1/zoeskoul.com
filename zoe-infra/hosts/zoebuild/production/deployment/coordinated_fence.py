"""Scope the scheduler pause and independently verify durable and loaded ingress."""

import copy
import json
import os
from pathlib import Path
import re
import stat
import time

import checks
from coordinated_database import command
from coordinated_journal import digest
from coordinated_services import EDGE
from deploy import require as need, sha

MONITOR = '/opt/zoeskoul/operations/zoebuild-billing/monitor.sh'
WEEKLY = '/home/deploy/.local/share/zoeskoul-db17-hotfix/operations-weekly/run-cron.sh'
MARK = b'# V20E21 held '
HOSTS = {'zoeskoul.com', 'origin-web.zoeskoul.com', 'build.zoeskoul.com', 'accounts.zoeskoul.com', 'payments.zoeskoul.com'}
EDGE_PATH = Path('/opt/edge-proxy/Caddyfile')


def cron(raw):
    lines = [s for s in raw.splitlines(keepends=True) if WEEKLY.encode() in s]
    need(len(lines) == 1, 'WEEKLY_CRON_SCOPE')
    original = lines[0].removeprefix(MARK)
    need(re.match(rb'^\s*0\s+0?3\s+\*\s+\*\s+(0|7|SUN)\s+', original, re.I), 'WEEKLY_CRON_TIME')
    return raw.replace(lines[0], original), raw.replace(lines[0], MARK + original)


class Jobs:
    def __init__(self, cfg):
        self.timer = cfg['timer']
        self.service = self.timer.removesuffix('.timer') + '.service'
        need(
            re.fullmatch(r'[a-z0-9-]*billing[a-z0-9-]*\.timer', self.timer)
            and {MONITOR, WEEKLY} <= cfg['dependencies'].keys(),
            'SCHEDULER_SCOPE',
        )
        self.relevant = cfg['hold']
        need(
            set(self.relevant) == {'timer', 'weekly'} and all(type(v) is bool for v in self.relevant.values()),
            'SCHEDULER_CLASSIFICATION',
        )
        self.args = ['crontab', '-u', 'deploy', '-l']

    def show(self, name, prop):
        return command(['systemctl', 'show', name, '--value', '--property=' + prop]).decode().strip()

    def state(self):
        active = self.show(self.timer, 'ActiveState')
        enabled = self.show(self.timer, 'UnitFileState')
        need(
            active in ('active', 'inactive')
            and enabled in ('enabled', 'disabled', 'static')
            and MONITOR in self.show(self.service, 'ExecStart')
            and self.service in self.show(self.timer, 'Triggers').split(),
            'TIMER_DRIFT',
        )
        raw = command(self.args)
        original, held = cron(raw)
        return {
            'timer': active,
            'enabled': enabled,
            'weekly': raw == original,
            'cron': sha(original),
            'units': sha(command(['systemctl', 'cat', self.timer, self.service])),
        }

    def desired(self, prior, job, hold):
        if hold and self.relevant[job]:
            return {
                'timer': 'inactive',
                'enabled': 'disabled' if prior['enabled'] == 'enabled' else prior['enabled'],
                'weekly': False,
            }
        return prior

    def set(self, job, prior, hold):
        goal = self.desired(prior, job, hold)
        if job == 'weekly':
            raw = command(self.args)
            original, held = cron(raw)
            need(sha(original) == prior['cron'] and raw == command(self.args), 'CRONTAB_CHANGED')
            command(['crontab', '-u', 'deploy', '-'], original if goal[job] else held)
        else:
            now = self.state()
            if now['enabled'] != goal['enabled']:
                command(['systemctl', 'disable' if hold else 'enable', self.timer])
            if now['timer'] != goal['timer']:
                command(['systemctl', 'stop' if goal['timer'] == 'inactive' else 'start', self.timer])

    def idle(self):
        tasks = command(['ps', '-eo', 'args=']).decode().splitlines()
        return (not self.relevant['timer'] or self.show(self.service, 'ActiveState') == 'inactive') and all(
            not any(path in line for line in tasks)
            for k, path in [('timer', MONITOR), ('weekly', WEEKLY)]
            if self.relevant[k]
        )

    def wait(self):
        end = time.monotonic() + 300
        while not self.idle():
            need(time.monotonic() < end, 'ACTIVE_JOB')
            time.sleep(2)


def unrelated(doc):
    result = copy.deepcopy(doc)
    for server in result['apps']['http']['servers'].values():
        keep = []
        for route in server['routes']:
            match = route.get('match', [])
            hosts = {h for m in match for h in m.get('host', [])}
            if hosts & HOSTS:
                need(all(m.get('host') and set(m['host']) <= HOSTS for m in match),
                     'MIXED_INGRESS_SCOPE')
            else:
                keep.append(route)
        server['routes'] = keep
        # Only exact target-host log assignments can differ. Preserve all
        # other server/app settings, unrelated log mappings, route order,
        # generated groups, wildcard and catch-all routes verbatim.
        logs = server.get('logs')
        if logs is not None:
            need(isinstance(logs, dict), 'INGRESS_LOG_SCOPE')
            if 'logger_names' in logs:
                names = logs['logger_names']
                need(isinstance(names, dict), 'INGRESS_LOG_SCOPE')
                logs['logger_names'] = {k: v for k, v in names.items() if k not in HOSTS}
                if not logs['logger_names']:
                    del logs['logger_names']
            if 'skip_hosts' in logs:
                names = logs['skip_hosts']
                need(isinstance(names, list) and all(isinstance(k, str) for k in names), 'INGRESS_LOG_SCOPE')
                logs['skip_hosts'] = [k for k in names if k not in HOSTS]
                if not logs['skip_hosts']:
                    del logs['skip_hosts']
    return result


class Edge:
    def __init__(self, cfg):
        self.args = checks.D + ['exec', '-i', EDGE]
        self.raw = {}
        self.pins = {}
        for name in ('original', 'fenced', 'open'):
            path = cfg['edge'][name]
            need(path in cfg['files'], 'EDGE_FILE_NOT_PINNED')
            raw = Path(path).read_bytes()
            self.raw[name] = raw
            doc = json.loads(
                command(self.args + ['caddy', 'adapt', '--adapter', 'caddyfile', '--config', '-'], raw)
            )
            if name == 'original':
                original = unrelated(doc)
            need(unrelated(doc) == original, 'UNRELATED_INGRESS_CHANGED')
            self.pins[name] = digest(doc)
        need(len(set(self.pins.values())) == 3, 'EDGE_STATES_NOT_DISTINCT')

    def state(self):
        mounted = command(self.args + ['cat', '/etc/caddy/Caddyfile'])
        need(EDGE_PATH.resolve() == EDGE_PATH and EDGE_PATH.read_bytes() == mounted, 'EDGE_BIND_DRIFT')
        loaded = digest(json.loads(command(self.args + ['wget', '-qO-', 'http://127.0.0.1:2019/config/'])))
        return (
            next((k for k, v in self.raw.items() if v == mounted), None),
            next((k for k, v in self.pins.items() if v == loaded), None),
        )

    def change(self, old, new, unloaded=False):
        disk, loaded = self.state()
        need((disk, loaded) in (((old, new),) if unloaded else ((old, old), (new, old))), 'EDGE_UNCERTAIN')
        if disk == old:
            # Docker bind-mounts this inode. Rename would leave the live
            # mount on obsolete bytes. The exact prior file is pinned.
            fd = os.open(EDGE_PATH, os.O_RDWR | os.O_NOFOLLOW)
            with os.fdopen(fd, 'r+b') as f:
                info = os.fstat(fd)
                need(
                    stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and f.read() == self.raw[old],
                    'EDGE_FILE_CHANGED',
                )
                f.seek(0)
                f.write(self.raw[new])
                f.truncate()
                f.flush()
                os.fsync(fd)
        if unloaded:
            need(self.state() == (new, new), 'EDGE_ABORT_DRIFT')
            return
        need(self.state() == (new, old), 'EDGE_STAGE_DRIFT')
        command(self.args + ['caddy', 'reload', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile'])

    def probe(self, mode):
        need(self.state() == (mode, mode), 'EDGE_NOT_LOADED')
        if mode == 'original':
            return
        for host, path, code in [
            ('zoeskoul.com', '/api/stripe/webhook', 503 if mode == 'fenced' else 404),
            ('origin-web.zoeskoul.com', '/api/stripe/webhook', 503 if mode == 'fenced' else 404),
            ('payments.zoeskoul.com', '/internal/worker', 404),
            ('payments.zoeskoul.com', '/webhooks/platform/stripe', 503 if mode == 'fenced' else 400),
        ]:
            # Empty unauthenticated request, never construct a Stripe event.
            actual = command(
                [
                    'curl',
                    '-sS',
                    '--noproxy',
                    '*',
                    '--max-time',
                    '10',
                    '--resolve',
                    host + ':443:127.0.0.1',
                    '-o',
                    '/dev/null',
                    '-w',
                    '%{http_code}',
                    '-X',
                    'POST',
                    'https://' + host + path,
                ]
            )
            need(actual == str(code).encode(), 'INGRESS_PROBE')
