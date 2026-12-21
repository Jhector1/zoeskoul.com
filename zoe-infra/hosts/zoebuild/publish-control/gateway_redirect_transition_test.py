"""Offline regression for the exact retained gateway -> redirect grant boundary."""
import hashlib
import sys
from pathlib import Path
from types import ModuleType
import unittest
from unittest.mock import patch

import production_gateway as candidate
import production_route_grants as grants
import publication_state as state
import production_gateway_test as fixture

EVIDENCE = Path(__file__).resolve().parent.parent / "production/deployment/recovery-evidence"
RETAINED = {
    "production_gateway": ("production_gateway.437866a7.py", "437866a7aa05d8f219c988f10fdba6daba1a5353de27a573615a99e867dcc00c"),
    "production_route_grants": ("production_route_grants.60c78100.py", "60c78100cb0009729b5c97ddc935b3f7214f81d2de6193fdbdd71e16e91b3e91"),
    "publication_http": ("publication_http.19ef0265.py", "19ef0265784a92ce8601b69d6ac331a605a3eb3ac5b1b158228e9f8748b7ee18"),
}


def retained_module(name):
    filename, pin = RETAINED[name]
    path = EVIDENCE / filename
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != pin:
        raise RuntimeError("RETAINED_REDIRECT_FIXTURE_PIN")
    module = ModuleType("retained_" + name)
    module.__file__ = str(path)
    exec(compile(raw, str(path), "exec"), module.__dict__)
    return module


class GatewayRedirectTransition(unittest.TestCase):
    def setUp(self):
        self.f = fixture.ProductionGateway()
        self.f.setUp()
        self.addCleanup(self.f.doCleanups)
        self.f.commit()
        self.old_grants = retained_module("production_route_grants")
        self.old_http = retained_module("publication_http")
        with patch.dict(sys.modules, {
            "production_route_grants": self.old_grants,
            "publication_http": self.old_http,
        }):
            self.old_gateway = retained_module("production_gateway")
        self.old = self.old_gateway.Routes(self.f.domain, self.f.home, self.f.routes.uid)
        self.new = candidate.Routes(self.f.domain, self.f.home, self.f.routes.uid)

    def guards(self):
        return (
            self.old.guard(self.f.host, self.f.project),
            self.new.guard(self.f.host, self.f.project),
        )

    def advance(self, **changes):
        self.f.grant = {**self.f.grant, **changes,
            "issuedAtMs": self.f.grant["issuedAtMs"] + 1,
            "expiresAtMs": self.f.grant["expiresAtMs"] + 1}
        return self.f.grant

    def test_retained_grants_survive_candidate_listener_switch(self):
        self.old_grants.install(self.f.root, self.f.entry, self.f.grant)
        before = self.guards()
        self.assertTrue(all(x is not None for x in before))
        self.old_grants.install(self.f.root, self.f.entry, self.advance())
        self.assertEqual(self.guards(), before)
        self.assertEqual(self.new.resolve(["alpha.fixture.app"], 443), self.old.resolve(["alpha.fixture.app"], 443))

    def test_empty_redirect_grant_requires_candidate_gateway_first(self):
        self.old_grants.install(self.f.root, self.f.entry, self.f.grant)
        data = self.advance(domainRedirects=[])
        with self.assertRaisesRegex(RuntimeError, "HOSTING_ROUTE_GRANT_SHAPE"):
            self.old_grants.validate(data, self.f.entry, state.read_runtime(self.f.root, self.f.project))
        grants.install(self.f.root, self.f.entry, data)
        old, new = self.guards()
        self.assertIsNone(old)
        self.assertIsNotNone(new)

    def test_older_grant_is_not_a_safe_automatic_rollback(self):
        self.old_grants.install(self.f.root, self.f.entry, self.f.grant)
        prior = dict(self.f.grant)
        grants.install(self.f.root, self.f.entry, self.advance(
            customHostnames=["customer.com"],
            domainRedirects=[[self.f.host, "customer.com", "project"]]))
        self.assertIsNone(self.guards()[0])
        self.assertIsNotNone(self.guards()[1])
        with self.assertRaisesRegex(RuntimeError, "HOSTING_GRANT_REPLAY"):
            self.old_grants.install(self.f.root, self.f.entry, prior)
        self.assertIsNotNone(self.guards()[1])


if __name__ == "__main__":
    unittest.main()
