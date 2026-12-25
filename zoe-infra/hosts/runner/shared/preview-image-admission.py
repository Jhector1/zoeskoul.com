#!/usr/bin/env python3
"""ZoeBuild's isolated shared sandbox-image pull boundary; never prunes images.

Run 'limit' against rendered Compose JSON as the operator. Run pull/audit as
that pool's rootless executor, under its per-daemon admission lock. Existing
images remain usable during overflow recovery; no new image is admitted at
capacity. The hosted publisher and Learning engines are not in this scope.
"""
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
from contextlib import contextmanager

ID = re.compile(r"sha256:[a-f0-9]{64}")
TAG = re.compile(r"[a-f0-9]{40}")
OWNER = re.compile(r"[a-z0-9][a-z0-9_-]*")
KEYS = {"defaultPerOwner", "defaultActorLimit", "imageMultiplier",
        "inventorySeconds", "registrySeconds", "pullSeconds"}
MAX_SAFE = 2**53 - 1


def require(condition, code):
    if not condition:
        raise ValueError(code)


def positive(value):
    require((type(value) is int or isinstance(value, str) and re.fullmatch(r"[1-9][0-9]*", value))
            and 0 < int(value) <= MAX_SAFE, "INVALID_PREVIEW_IMAGE_POLICY_VALUE")
    return int(value)


def validate_policy(policy):
    require(isinstance(policy, dict) and set(policy) == KEYS, "INVALID_PREVIEW_IMAGE_POLICY_SHAPE")
    require(all(type(value) is int for value in policy.values()), "INVALID_PREVIEW_IMAGE_POLICY_TYPE")
    for value in policy.values():
        positive(value)
    return policy


def image_limit(config, policy):
    policy = validate_policy(policy)
    env = config["services"]["runner"]["environment"]
    require(env.get("RUNNER_EXECUTION_POOL") == "zoebuild", "NOT_ZOEBUILD_EXECUTOR")
    shared = positive(env.get("MAX_ACTIVE_SESSIONS_PER_USER", policy["defaultActorLimit"]))
    # Same effective limit as previewOwnerLimit() in the Runner. The explicit
    # actor override wins; the generic session ceiling caps the default only.
    owner_limit = (positive(env["RUNNER_MAX_CONCURRENT_PER_ACTOR"])
                   if "RUNNER_MAX_CONCURRENT_PER_ACTOR" in env
                   else min(policy["defaultPerOwner"], shared))
    return positive(owner_limit * policy["imageMultiplier"])


def repository(owner):
    require(OWNER.fullmatch(owner), "INVALID_PREVIEW_IMAGE_REPOSITORY")
    return f"ghcr.io/{owner}/zoeskoul-runtime"


def inventory(raw, repo):
    """Docker lists one row per reference; count distinct immutable IDs.

    Only the shared ZoeBuild runtime repository is counted. Renderer, published
    runtimes and unclassified dangling images are not inferred to be previews.
    """
    images = {}
    for line in raw.splitlines():
        row = json.loads(line)
        if row["Repository"] != repo:
            continue
        image = row["ID"]
        require(ID.fullmatch(image), "INVALID_PREVIEW_IMAGE_ID")
        digests = images.setdefault(image, set())
        digest = row["Digest"]
        if digest != "<none>":
            require(ID.fullmatch(digest), "INVALID_PREVIEW_IMAGE_DIGEST")
            digests.add(f"{repo}@{digest}")
    return images


def inspect_registry_digest(raw):
    # Match the existing release registry proof's top-level Digest line, not
    # architecture manifests or arbitrary digest text in the output.
    digests = re.findall(r"^Digest:\s+(sha256:[0-9a-f]{64})\s*$", raw, re.M)
    require(len(digests) == 1, "PREVIEW_IMAGE_REGISTRY_DIGEST_UNVERIFIED")
    return digests[0]


def report(images, pending, limit, status):
    print(json.dumps({"event": "ZOEBUILD_PREVIEW_IMAGE_CAPACITY", "status": status,
                      "localImages": len(images), "pendingImages": len(pending), "limit": limit,
                      "imageIds": sorted(images), "pendingRefs": sorted(pending)}, sort_keys=True), file=sys.stderr, flush=True)


def guarded_operation(mode, ref, repo, limit, policy, docker, reservations):
    """All callers hold the same rootless daemon lock across inspect and pull."""
    validate_policy(policy)
    positive(limit)
    def current():
        return inventory(docker(["image", "ls", "--all", "--digests", "--no-trunc",
                                 "--format", "{{json .}}"], policy["inventorySeconds"]), repo)
    if mode == "pull":
        require(isinstance(ref, str), "INVALID_PREVIEW_IMAGE_OPERATION")
        if ref.startswith(repo + ":") and TAG.fullmatch(ref[len(repo)+1:]):
            # Pin the verified release tag before deciding whether it consumes
            # a new slot. No mutable tag is pulled by this gate.
            raw = docker(["buildx", "imagetools", "inspect", ref], policy["registrySeconds"])
            ref = repo + "@" + inspect_registry_digest(raw)
        require(ref.startswith(repo + "@") and ID.fullmatch(ref[len(repo)+1:]),
                "INVALID_PREVIEW_IMAGE_REFERENCE")
    else:
        require(mode == "audit", "INVALID_PREVIEW_IMAGE_OPERATION")
    images = current()

    def local_id(rows, candidate):
        matches = [image for image, digests in rows.items() if candidate in digests]
        require(len(matches) <= 1, "AMBIGUOUS_PREVIEW_IMAGE_IDENTITY")
        if not matches:
            return None
        inspected = json.loads(docker(["image", "inspect", candidate], policy["inventorySeconds"]))
        require(isinstance(inspected, list) and len(inspected) == 1 and
                inspected[0]["Id"] == matches[0] and candidate in (inspected[0].get("RepoDigests") or []),
                "PREVIEW_IMAGE_IDENTITY_DRIFT")
        return matches[0]

    # Failed or interrupted pulls retain their exact digest reservations.
    # A verified local image replaces its reservation rather than double
    # counting. No age-based release of an unverified in-flight pull.
    pending = reservations.load()
    require(all(candidate.startswith(repo + "@") and ID.fullmatch(candidate[len(repo)+1:])
                for candidate in pending), "INVALID_PREVIEW_IMAGE_RESERVATION")
    unresolved = {candidate for candidate in pending if not local_id(images, candidate)}
    if unresolved != pending:
        reservations.save(unresolved)
    pending = unresolved
    if mode == "audit":
        compliant = len(images) + len(pending) <= limit
        report(images, pending, limit, "PASS" if compliant else "OVERFLOW")
        require(compliant, "PREVIEW_IMAGE_CAPACITY_OVERFLOW")
        return None
    if local_id(images, ref):
        # Recovery using an already-local exact digest consumes no new slot.
        report(images, pending, limit, "LOCAL_REUSE" if len(images)+len(pending) <= limit else "OVERFLOW_LOCAL_REUSE")
        return ref
    if len(images) + len(pending) + (0 if ref in pending else 1) > limit:
        report(images, pending, limit, "CAPACITY_BLOCKED")
        raise ValueError("PREVIEW_IMAGE_CAPACITY_EXHAUSTED")
    pending.add(ref)
    reservations.save(pending)
    # On any exception, preserve the reservation. Retrying the same immutable
    # ref reuses it; an operator must reconcile an abandoned unknown outcome.
    docker(["pull", ref], policy["pullSeconds"])
    images = current()
    require(local_id(images, ref), "PREVIEW_IMAGE_PULL_IDENTITY_UNVERIFIED")
    pending = {candidate for candidate in pending if not local_id(images, candidate)}
    reservations.save(pending)
    compliant = len(images) + len(pending) <= limit
    report(images, pending, limit, "PASS" if compliant else "OVERFLOW")
    require(compliant, "PREVIEW_IMAGE_CAPACITY_DRIFT")
    return ref


class PullReservations:
    """Exact pending digest set in the executor's private runtime directory."""
    def __init__(self, runtime):
        self.path = runtime / "zoebuild-preview-image-reservations.json"

    def load(self):
        try:
            fd = os.open(self.path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
        except FileNotFoundError:
            return set()
        with os.fdopen(fd) as f:
            st = os.fstat(f.fileno())
            require(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid() and st.st_nlink == 1
                    and not st.st_mode & 0o077, "UNSAFE_EXECUTOR_IMAGE_RESERVATIONS")
            values = json.load(f)
        require(isinstance(values, list) and all(isinstance(v, str) for v in values)
                and len(values) == len(set(values)), "INVALID_PREVIEW_IMAGE_RESERVATION")
        return set(values)

    def save(self, pending):
        fd, name = tempfile.mkstemp(prefix=".preview-images-", dir=self.path.parent)
        try:
            with os.fdopen(fd, "w") as f:
                json.dump(sorted(pending), f)
                f.flush()
                os.fsync(f.fileno())
            os.replace(name, self.path)
        finally:
            if os.path.exists(name):
                os.unlink(name)


@contextmanager
def executor_lock(runtime):
    # Owned by the executor account, never a project workspace or public path.
    st = runtime.stat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == os.geteuid() and not st.st_mode & 0o077,
            "UNSAFE_EXECUTOR_RUNTIME_DIRECTORY")
    fd = os.open(runtime / "zoebuild-preview-image-admission.lock",
                 os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        st = os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid() and st.st_nlink == 1
                and not st.st_mode & 0o077, "UNSAFE_EXECUTOR_IMAGE_LOCK")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("PREVIEW_IMAGE_ADMISSION_BUSY") from None
        yield
    finally:
        os.close(fd)


def run_executor(mode, owner, limit, policy, ref):
    uid = os.geteuid()
    require(uid != 0, "ROOTFUL_EXECUTOR_FORBIDDEN")
    runtime = Path(f"/run/user/{uid}")
    sock = runtime / "docker.sock"
    st = sock.stat()
    require(stat.S_ISSOCK(st.st_mode) and st.st_uid == uid, "INVALID_EXECUTOR_SOCKET")
    # Never consult Docker's ambient context or a rootful fallback.
    env = dict(os.environ, XDG_RUNTIME_DIR=str(runtime))
    for key in ("DOCKER_HOST", "DOCKER_CONTEXT"):
        env.pop(key, None)
    def docker(args, timeout):
        return subprocess.check_output(["/usr/bin/docker", "--host", f"unix://{sock}", *args],
                                       text=True, stdin=subprocess.DEVNULL, timeout=timeout, env=env)
    security = json.loads(docker(["info", "--format", "{{json .SecurityOptions}}"], policy["inventorySeconds"]))
    require(isinstance(security, list) and any(s.split(",")[0] == "name=rootless" for s in security),
            "ROOTFUL_EXECUTOR_FORBIDDEN")
    with executor_lock(runtime):
        return guarded_operation(mode, ref, repository(owner), limit, policy, docker, PullReservations(runtime))


def main(args):
    if len(args) == 2 and args[0] == "limit":
        print(image_limit(json.load(sys.stdin), json.loads(Path(args[1]).read_text())))
        return
    require(len(args) == 5 and args[0] in ("pull", "audit"), "INVALID_PREVIEW_IMAGE_COMMAND")
    mode, owner, limit, raw, ref = args
    policy = validate_policy(json.loads(raw))
    result = run_executor(mode, owner, positive(limit), policy, ref)
    if result is not None:
        print(result)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (ValueError, TypeError, KeyError, OSError, subprocess.SubprocessError) as exc:
        # Do not print raw Compose configuration, subprocess stdout or secrets.
        code = str(exc) if isinstance(exc, ValueError) and re.fullmatch(r"[A-Z_]+", str(exc)) else type(exc).__name__
        print(f"ZOEBUILD_PREVIEW_IMAGE_ADMISSION_FAIL={code}", file=sys.stderr)
        sys.exit(1)
