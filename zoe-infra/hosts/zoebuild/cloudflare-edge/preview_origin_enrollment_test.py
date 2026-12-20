import copy
import json
import contextlib
import io
import unittest
from unittest.mock import patch

import preview_origin_enrollment as p


class PreviewOriginTest(unittest.TestCase):
    def setUp(self):
        self.config = {'ingress': [{'hostname': p.PUBLISH, 'service': 'http://172.30.0.1:33109'},
                                   {'service': 'http_status:404'}]}
        self.dns = {'name': p.HOST, 'type': 'CNAME', 'content': p.TUNNEL + '.cfargotunnel.com',
                    'proxied': True}

    def test_route_plan_preserves_publication(self):
        before = copy.deepcopy(self.config)
        plan = p.route_plan(self.config, [])
        self.assertEqual(before, self.config)
        self.assertFalse(plan['routePresent'])
        self.assertEqual(plan['route']['service'], 'http://172.30.0.1:33110')
        self.config['ingress'].insert(1, plan['route'])
        self.assertTrue(p.route_plan(self.config, [self.dns])['routePresent'])

    def test_rejects_wrong_dns_or_extra_route(self):
        for invalid in ({**self.dns, 'proxied': False}, {**self.dns, 'content': 'other'}, {**self.dns, 'name': p.PUBLISH}):
            with self.assertRaises(RuntimeError):
                p.route_plan(self.config, [invalid])
        self.config['ingress'].insert(0, {'hostname': '*', 'service': 'http://localhost:80'})
        with self.assertRaises(RuntimeError):
            p.route_plan(self.config, [])

    def test_bridge_only(self):
        files = p.unit_files('br-ac1404f036b5')
        self.assertIn('ListenStream=172.30.0.1:33110', files[p.SOCKET])
        self.assertIn('BindToDevice=br-ac1404f036b5', files[p.SOCKET])
        self.assertIn('10.203.1.1:33005', files[p.SERVICE])
        self.assertTrue(p.check_listener(['172.30.0.1%br-abc:33110'], 'br-abc', required=True))
        for rows in (['0.0.0.0:33110'], ['172.30.0.1%br-wrong:33110'], [], ['172.30.0.1:33110', '0.0.0.0:33110']):
            with self.assertRaises(RuntimeError):
                p.check_listener(rows, 'br-abc', required=True)

    def test_rejects_candidate_without_preview_configuration(self):
        row = {'State': {'Running': True}, 'Config': {'Env': [], 'Image':
            'ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:' + '1'*64},
            'NetworkSettings': {'Ports': {'8090/tcp': [{'HostIp': p.TARGET, 'HostPort': str(p.SIGNER_PORT)}]}}}
        with patch.object(p.connector, 'inspect', return_value=row), patch.object(p, 'addresses', return_value=[p.TARGET+':33005']):
            self.assertFalse(p.signer_ready(''))
            with self.assertRaisesRegex(RuntimeError, 'PREVIEW_SIGNER_NOT_CONFIGURED'):
                p.signer_ready(row['Config']['Image'])

    def test_selected_signer_must_prove_transport(self):
        import preview_transport_canary as canary
        image = 'ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:'+'1'*64
        master = 'a'*64
        row = {'State': {'Running': True}, 'Image': 'sha256:fixture', 'Config': {
            'Image': image, 'Env': ['ZOEBUILD_CLOUDFLARE_PREVIEW_CONFIG_FILE=/run/zoebuild-cloudflare-preview.json']},
            'Mounts': [{'Destination':'/run/zoebuild-cloudflare-preview.json','Type':'bind',
                        'Source':'/var/lib/zoebuild-deploy/media-secrets/zoebuild-cloudflare-preview.json','RW':False}],
            'NetworkSettings': {'Ports': {'8090/tcp': [{'HostIp': p.TARGET, 'HostPort': str(p.SIGNER_PORT)}]}}}
        pinned = {'Id': row['Image'], 'RepoDigests': [image]}
        host = canary.identity('pages.dev')
        test = self
        class Response:
            status = 200
            def getheader(self, name, default): return 'private, no-store'
            def read(self, limit): return canary.expected(master, host, 'b'*32)
        class Connection:
            def request(self, method, path, headers):
                test.assertEqual(method, 'GET')
                test.assertEqual(path, canary.PROBE+'?nonce='+'b'*32)
                test.assertEqual(headers['Host'], p.HOST)
                test.assertEqual(headers['X-Zoebuild-Cloudflare-Preview-Host'], host)
                test.assertEqual(headers['X-Zoebuild-Cloudflare-Preview-Auth'], canary.pages_credential(master, host))
            def getresponse(self): return Response()
            def close(self): pass
        with patch.object(p.connector, 'inspect', side_effect=[row, pinned]), \
             patch.object(p, 'addresses', return_value=[p.TARGET+':33005']), \
             patch.object(p, 'read_preview_master', return_value=master), patch.object(p, 'denied'), patch.object(p.secrets, 'token_hex', return_value='b'*32), \
             patch.object(p.http.client, 'HTTPConnection', return_value=Connection()):
            self.assertTrue(p.signer_ready(image))
        with patch.object(p.connector, 'inspect', side_effect=[row, {**pinned,'Id':'wrong'}]), \
             patch.object(p, 'addresses', return_value=[p.TARGET+':33005']):
            with self.assertRaisesRegex(RuntimeError, 'PREVIEW_SIGNER_IMAGE_ID_DRIFT'):
                p.signer_ready(image)


class ProviderEnrollmentTest(unittest.TestCase):
    image = 'ghcr.io/jhector1/zoeskoul-zoebuild-ingress-signer@sha256:'+'a'*64
    zone = 'b'*32
    def setUp(self):
        self.config = {'ingress': [{'hostname': p.PUBLISH, 'service': 'http://172.30.0.1:33109'},
                                   {'service': 'http_status:404'}],
                       'warp-routing': {'enabled': False}}
        self.dns = []
        self.version = 1
        self.writes = []
        self.checked = 0

    def inventory(self, token):
        import preflight
        self.assertEqual(token, 'read')
        cfg = copy.deepcopy(self.config)
        plan = p.route_plan(cfg, self.dns)
        candidate = {**cfg, 'ingress': cfg['ingress'] if plan['routePresent']
                     else [cfg['ingress'][0], plan['route'], cfg['ingress'][-1]]}
        plan.update(version=self.version, accountId=p.ACCOUNT, tunnelId=p.TUNNEL,
                    zoneId=self.zone, configSha256=preflight.fingerprint(cfg),
                    candidateSha256=preflight.fingerprint(candidate),
                    dnsSha256=preflight.fingerprint(self.dns))
        return plan, candidate

    def host(self):
        self.checked += 1

    def write(self, url, token, method, payload):
        import preflight
        self.assertEqual(token, 'write')
        self.assertEqual(self.checked, 1)
        self.writes.append((method, url, copy.deepcopy(payload)))
        if method == 'PUT':
            self.assertEqual(url, f'{preflight.API}/accounts/{p.ACCOUNT}/cfd_tunnel/{p.TUNNEL}/configurations')
            self.assertEqual(payload['config']['ingress'][0], self.config['ingress'][0])
            self.assertEqual(payload['config']['ingress'][-1], self.config['ingress'][-1])
            self.assertEqual(payload['config']['warp-routing'], {'enabled': False})
            self.config = payload['config']
            self.version += 1
        else:
            self.assertEqual(method, 'POST')
            self.assertEqual(url, f'{preflight.API}/zones/{self.zone}/dns_records')
            self.assertEqual(payload, {'type':'CNAME','name':p.HOST,'content':p.TUNNEL+'.cfargotunnel.com',
                                       'proxied':True,'ttl':1})
            self.dns = [payload]
        return json.dumps({'success':True,'result':{}})

    def apply(self, expected=None, host=None, request=None):
        import preflight
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            p.apply_provider(expected or preflight.fingerprint(self.inventory('read')[0]), self.image,
                             'read', 'write', inventory=self.inventory, host_check=host or self.host,
                             request=request or self.write)

    def test_enroll_exact_and_idempotent(self):
        self.apply()
        self.assertEqual([w[0] for w in self.writes], ['PUT','POST'])
        self.assertTrue(self.inventory('read')[0]['routePresent'])
        self.assertTrue(self.inventory('read')[0]['dnsPresent'])
        self.apply()
        self.assertEqual(len(self.writes), 2)

    def test_resume_after_route_only(self):
        plan, self.config = self.inventory('read')
        self.version += 1
        self.apply()
        self.assertEqual([w[0] for w in self.writes], ['POST'])

    def test_review_drift_blocks_before_host(self):
        with self.assertRaisesRegex(RuntimeError, 'PREVIEW_PROVIDER_PLAN_DRIFT'):
            self.apply(expected='0'*64)
        self.assertEqual(self.checked, 0)
        self.assertEqual(self.writes, [])

    def test_host_failure_blocks_provider(self):
        def fail(): raise RuntimeError('PREVIEW_RELAY_NOT_LISTENING')
        with self.assertRaisesRegex(RuntimeError, 'PREVIEW_RELAY_NOT_LISTENING'):
            self.apply(host=fail)
        self.assertEqual(self.writes, [])

    def test_plan_drift_after_host(self):
        def drift(): self.version += 1
        with self.assertRaisesRegex(RuntimeError, 'PREVIEW_PROVIDER_PLAN_DRIFT'):
            self.apply(host=drift)
        self.assertEqual(self.writes, [])

    def test_uncertain_write_not_retried(self):
        def uncertain(*args):
            self.write(*args)
            raise OSError('lost response')
        with self.assertRaises(OSError):
            self.apply(request=uncertain)
        self.assertEqual([w[0] for w in self.writes], ['PUT'])
        self.assertEqual(self.dns, [])

    def test_unconfirmed_route_blocks_dns(self):
        def false_receipt(*args):
            self.writes.append(args)
            return json.dumps({'success':True,'result':{}})
        with self.assertRaisesRegex(RuntimeError, 'PREVIEW_ROUTE_WRITE_UNCONFIRMED'):
            self.apply(request=false_receipt)
        self.assertEqual(len(self.writes), 1)

    def test_conflicting_global_route_blocks(self):
        self.config['ingress'].insert(1, {'hostname':'*.zoeskoul.com','service':'http://elsewhere'})
        with self.assertRaises(RuntimeError):
            self.apply()
        self.assertEqual(self.writes, [])

if __name__ == '__main__':
    unittest.main()
