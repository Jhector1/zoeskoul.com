"""Offline Runner pin, Compose rendering and reconciliation with fixture values."""
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import unittest

import activation
import checks
import runner_admission

RUNNER = Path(__file__).resolve().parents[3] / "runner"
TOOLS = {"ZOEBUILD_PREVIEW_TOOLCHAIN": "oj", "ZOEBUILD_BUILD_TOOLCHAIN": "vite"}
BUDGET = {"RUNNER_PREVIEW_BUDGET_MEMORY_MIB": "2048", "RUNNER_PREVIEW_BUDGET_CPU_MILLIS": "2000",
          "RUNNER_BUILD_MEMORY_LIMIT_MB": "1024", "RUNNER_PREVIEW_INSTALL_MEMORY_LIMIT_MB": "1024",
          "RUNNER_BUILD_CPU_QUOTA": "100000", "RUNNER_MAX_CONCURRENT_GLOBAL": "3",
          "RUNNER_MAX_CONCURRENT_PER_ACTOR": "2"}


class PreviewToolchains(unittest.TestCase):
    def test_reconciliation_rejects_omission_duplicates_and_wrong_selection(self):
        live = [f"{k}={v}" for k, v in TOOLS.items()]
        checks.check_runner_toolchains(live, TOOLS)
        for key in TOOLS:
            wrong = {**TOOLS, key: "vite" if TOOLS[key] == "oj" else "oj"}
            for rendered in (wrong, {k: v for k, v in TOOLS.items() if k != key}):
                with self.assertRaisesRegex(RuntimeError, "TOOLCHAIN_DRIFT"):
                    checks.check_runner_toolchains(live, rendered)
            for values in (live + [live[0]], live[1:], [f"{k}={v}" for k, v in wrong.items()]):
                with self.assertRaisesRegex(RuntimeError, "TOOLCHAIN_DRIFT"):
                    checks.check_runner_toolchains(values, TOOLS)

    @unittest.skipUnless(shutil.which("docker") or os.getenv("ZOEMAIL_COMPOSE"), "Requires Compose CLI only")
    def test_render_before_after_image_refresh_candidate_and_rollback(self):
        write_pins = runpy.run_path(str(RUNNER / "shared/latest-zoebuild-images.py"))["write_pins"]
        verify = runpy.run_path(str(RUNNER / "shared/verify-image-pins.py"))["verify"]
        def ref(name, char):
            return f"ghcr.io/jhector1/zoeskoul-{name}@sha256:" + char * 64
        with tempfile.TemporaryDirectory() as root:
            base = Path(root) / "zoebuild"
            base.mkdir()
            (base.parent / "shared").mkdir()
            for rel in ("zoebuild/compose.yml", "shared/runner-service.yml"):
                shutil.copyfile(RUNNER / rel, Path(root) / rel)
            env = base / ".env"
            settings = dict(BUDGET, GHCR_OWNER="jhector1", RUNNER_EXECUTION_POOL="zoebuild",
                            RUNNER_DOCKER_SOCKET_HOST="/fixture/docker.sock", RUNNER_WORKSPACE_HOST_ROOT="/fixture/work",
                            RUNNER_SERVICE_IMAGE_REF=ref("runner", "a"), RUNNER_IMAGE_REF=ref("runtime", "b"))
            def render(overlay=None):
                standalone = os.getenv("ZOEMAIL_COMPOSE")
                cmd = [standalone] if standalone else ["docker", "compose"]
                cmd += ["--env-file", ".env", "-f", "compose.yml"]
                if overlay:
                    (base / "overlay.json").write_text(json.dumps(overlay))
                    cmd += ["-f", "overlay.json"]
                cfg = json.loads(subprocess.check_output(cmd + ["config", "--format", "json"], cwd=base,
                                                         env={"PATH": os.environ["PATH"], "HOME": str(base)}))
                actual = cfg["services"]["runner"]["environment"]
                self.assertEqual({k: actual[k] for k in {**TOOLS, **BUDGET}}, {**TOOLS, **BUDGET})
                return cfg
            for selected in ({}, TOOLS):
                env.write_text("".join(f"{k}={v}\n" for k,v in {**settings, **selected}.items()))
                verify(render(), settings)
                write_pins(env, ref("runner", "c"), ref("runtime", "d"), "jhector1")
                current = render()
                verify(current, dict(settings, RUNNER_SERVICE_IMAGE_REF=ref("runner", "c"), RUNNER_IMAGE_REF=ref("runtime", "d")))
                policy = {"preview_budget": dict(activation.PREVIEW_TRIAL_BUDGET, max_concurrent_per_actor=2)}
                image = ref("runner", "e")
                candidate = activation.preview_runner_overlay(image, policy)
                activation.check_preview_runner_overlay(current, render(candidate), image, policy)
                svc = dict(name=runner_admission.NAME, service="runner", project="zoebuild-runner",
                           candidate_image=image, overlays={"candidate": candidate})
                # Some Compose versions omit explicit false in bind options.
                # Assert the environment separately and preserve the strict
                # production mount check even when local rendering loses it.
                admitted = render(runner_admission.overlay(svc))
                runner = admitted["services"]["runner"]
                self.assertEqual(runner["image"], image)
                self.assertEqual(runner["environment"], render(candidate)["services"]["runner"]["environment"])
                mount = runner_admission.target_mounts(runner)[0]
                if "create_host_path" in mount["bind"]:
                    runner_admission.check_resolved(current, admitted, svc)
                else:
                    with self.assertRaisesRegex(RuntimeError, "RUNNER_ADMISSION_MOUNT_SCOPE"):
                        runner_admission.check_resolved(current, admitted, svc)
                rollback = activation.overlay("runner", ref("runner", "c"))
                activation.check_overlay(current, render(rollback), "runner", ref("runner", "c"))
