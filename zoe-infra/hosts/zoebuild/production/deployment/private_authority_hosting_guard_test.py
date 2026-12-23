import unittest
from activation import PRIVATE_AUTHORITY_HOSTING_ENV, verify_private_authority_hosting_candidate

def row(env):return {'Config':{'Env':[k+'='+v for k,v in env.items()]}}

class PrivateAuthorityHostingGuardTests(unittest.TestCase):
    def test_dark_initial_install(self):
        verify_private_authority_hosting_candidate([row({}),row({})],{})

    def test_enabled_peers_require_all_four_settings(self):
        env=PRIVATE_AUTHORITY_HOSTING_ENV
        peers=[row(env),row(env)]
        verify_private_authority_hosting_candidate(peers,{'environment':env})
        for key in env:
            with self.subTest(key=key), self.assertRaises(RuntimeError):
                verify_private_authority_hosting_candidate(peers,{'environment':{k:v for k,v in env.items() if k!=key}})
        with self.assertRaises(RuntimeError):
            verify_private_authority_hosting_candidate([row(env),row({})],{'environment':env})

    def test_explicit_rollout_requires_reviewed_peers(self):
        with self.assertRaises(RuntimeError):
            verify_private_authority_hosting_candidate([row({}),row({})],{'environment':PRIVATE_AUTHORITY_HOSTING_ENV},required=True)

    def test_reject_duplicate_or_drifted_peer(self):
        peer=row(PRIVATE_AUTHORITY_HOSTING_ENV)
        peer['Config']['Env'].append('ZOEBUILD_HOSTED_FENCED_PRODUCTION=0')
        with self.assertRaises(RuntimeError):
            verify_private_authority_hosting_candidate([peer,row(PRIVATE_AUTHORITY_HOSTING_ENV)],{'environment':PRIVATE_AUTHORITY_HOSTING_ENV})

if __name__=='__main__':unittest.main()
