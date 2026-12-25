import contextlib
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("preview_image_admission", HERE / "preview-image-admission.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)
POLICY = json.loads((HERE / "preview-image-policy.generated.json").read_text())
REPO = "ghcr.io/jhector1/zoeskoul-runtime"


def digest(n):
    return "sha256:" + f"{n:064x}"


def ref(n):
    return REPO + "@" + digest(n)


def row(n, repository=REPO, d=None):
    return {"Repository": repository, "Tag": "<none>", "ID": digest(n),
            "Digest": d if d is not None else digest(n)}


class FakeDocker:
    def __init__(self, n=0):
        self.rows = [row(i) for i in range(1, n+1)]
        self.calls = []
        self.fail_pull = False
        self.overflow_on_pull = False
        self.inspection_drift = False

    def __call__(self, args, timeout):
        self.calls.append((args, timeout))
        if args[:2] == ["image", "ls"]:
            return "\n".join(json.dumps(r) for r in self.rows)
        if args[:2] == ["image", "inspect"]:
            selected = next(r for r in self.rows if r["Repository"]+"@"+r["Digest"] == args[-1])
            return json.dumps([{"Id": digest(999) if self.inspection_drift else selected["ID"],
                                "RepoDigests": [args[-1]]}])
        if args[:3] == ["buildx", "imagetools", "inspect"]:
            return "Name: " + args[-1] + "\nDigest: " + digest(5) + "\n"
        if args[0] == "pull":
            if self.fail_pull:
                raise subprocess.TimeoutExpired(args, timeout)
            n = int(args[1].split(":")[-1], 16)
            self.rows.append(row(n))
            if self.overflow_on_pull:
                self.rows.append(row(99))
            return "pulled"
        raise AssertionError(args)

    @property
    def pulls(self):
        return [args[1] for args, _ in self.calls if args[0] == "pull"]


class PreviewImageAdmissionTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.runtime = Path(self.directory.name)
        self.reservations = gate.PullReservations(self.runtime)

    def operate(self, docker, candidate, mode="pull", limit=4):
        with contextlib.redirect_stderr(io.StringIO()):
            return gate.guarded_operation(mode, candidate, REPO, limit, POLICY, docker, self.reservations)

    def test_effective_owner_limit_matches_runner_override_and_fallback(self):
        def limit(**env):
            return gate.image_limit({"services": {"runner": {"environment": {"RUNNER_EXECUTION_POOL": "zoebuild", **env}}}}, POLICY)
        self.assertEqual(limit(), min(POLICY["defaultPerOwner"], POLICY["defaultActorLimit"]) * POLICY["imageMultiplier"])
        self.assertEqual(limit(MAX_ACTIVE_SESSIONS_PER_USER="1"), POLICY["imageMultiplier"])
        self.assertEqual(limit(MAX_ACTIVE_SESSIONS_PER_USER="1", RUNNER_MAX_CONCURRENT_PER_ACTOR="3"), 3 * POLICY["imageMultiplier"])
        for bad in ("0", "", "-1", "1.5", "NaN", "999999999999999999999"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                limit(RUNNER_MAX_CONCURRENT_PER_ACTOR=bad)
        with self.assertRaisesRegex(ValueError, "NOT_ZOEBUILD_EXECUTOR"):
            limit(RUNNER_EXECUTION_POOL="zoeskoul-learning")

    def test_inventory_deduplicates_tags_and_keeps_other_repositories_out(self):
        rows = [row(1), {**row(1), "Tag": "prod"}, row(1, d=digest(7)),
                row(2, d="<none>"), row(3, "ghcr.io/jhector1/zoeskoul-publish-pilot"),
                row(4, "<none>", "<none>")]
        images = gate.inventory("\n".join(map(json.dumps, rows)), REPO)
        self.assertEqual(images, {digest(1): {ref(1), ref(7)}, digest(2): set()})

    def test_fifth_image_is_refused_without_docker_pull(self):
        docker = FakeDocker(4)
        with self.assertRaisesRegex(ValueError, "CAPACITY_EXHAUSTED"):
            self.operate(docker, ref(5))
        self.assertEqual(docker.pulls, [])

    def test_existing_digest_is_reusable_even_during_overflow(self):
        docker = FakeDocker(5)
        self.assertEqual(self.operate(docker, ref(1)), ref(1))
        self.assertEqual(docker.pulls, [])
        with self.assertRaisesRegex(ValueError, "CAPACITY_OVERFLOW"):
            self.operate(docker, "", "audit")
        self.assertEqual(docker.pulls, [])

    def test_verified_tag_is_resolved_before_pull(self):
        docker = FakeDocker(3)
        self.assertEqual(self.operate(docker, REPO+":"+"a"*40), ref(5))
        self.assertEqual(docker.pulls, [ref(5)])
        self.assertEqual(len(docker.rows), 4)
        self.assertEqual(self.reservations.load(), set())
        self.assertEqual(self.operate(docker, REPO+":"+"a"*40), ref(5))
        self.assertEqual(docker.pulls, [ref(5)])

    def test_uncertain_pull_retains_slot_and_same_digest_can_retry(self):
        docker = FakeDocker(3)
        docker.fail_pull = True
        with self.assertRaises(subprocess.TimeoutExpired):
            self.operate(docker, ref(4))
        self.assertEqual(self.reservations.load(), {ref(4)})
        with self.assertRaisesRegex(ValueError, "CAPACITY_EXHAUSTED"):
            self.operate(docker, ref(5))
        docker.fail_pull = False
        self.assertEqual(self.operate(docker, ref(4)), ref(4))
        self.assertEqual(self.reservations.load(), set())
        self.assertEqual(docker.pulls, [ref(4), ref(4)])

    def test_late_completed_pull_reconciles_exact_reservation(self):
        docker = FakeDocker(3)
        self.reservations.save({ref(4)})
        docker.rows.append(row(4))
        self.operate(docker, "", "audit")
        self.assertEqual(self.reservations.load(), set())
        self.assertEqual(docker.pulls, [])

    def test_external_pull_drift_is_reported_not_pruned(self):
        docker = FakeDocker(3)
        docker.overflow_on_pull = True
        with self.assertRaisesRegex(ValueError, "CAPACITY_DRIFT"):
            self.operate(docker, ref(4))
        self.assertEqual(len(docker.rows), 5)
        self.assertEqual(docker.pulls, [ref(4)])

    def test_invalid_ref_and_local_inspect_drift_fail_closed(self):
        docker = FakeDocker(3)
        for bad in (REPO+":latest", "other@"+digest(1), "--all"):
            with self.assertRaisesRegex(ValueError, "INVALID_PREVIEW_IMAGE_REFERENCE"):
                self.operate(docker, bad)
        docker.inspection_drift = True
        with self.assertRaisesRegex(ValueError, "IDENTITY_DRIFT"):
            self.operate(docker, ref(1))
        self.assertEqual(docker.pulls, [])

    def test_lock_prevents_parallel_admission(self):
        with gate.executor_lock(self.runtime):
            with self.assertRaisesRegex(ValueError, "ADMISSION_BUSY"):
                with gate.executor_lock(self.runtime):
                    self.fail("Concurrent lock admitted")
        with gate.executor_lock(self.runtime):
            pass

    def test_reservation_symlinks_and_malformed_policy_are_rejected(self):
        path = self.reservations.path
        path.symlink_to(self.runtime / "missing")
        with self.assertRaises(OSError):
            self.reservations.load()
        with self.assertRaises(ValueError):
            gate.validate_policy({**POLICY, "imageMultiplier": True})


if __name__ == "__main__":
    unittest.main()
