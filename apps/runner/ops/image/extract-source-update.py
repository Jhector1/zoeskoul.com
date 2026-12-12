"""Extract a bounded Runner source overlay into a new, unpublished tree."""

import hashlib
import json
import pathlib
import shutil
import sys
import tarfile


# Complete transitive runtime workspace dependency closure. The contract
# below rejects additions or manifest changes until the packaging plan is
# deliberately updated. Source-export packages must ship together.
SOURCE_PACKAGES = (
    "build-contracts", "build-executor-contracts", "build-preparation",
    "build-registry", "build-template-registry", "learning-contracts", "workspace-contracts",
)
COMPILED_PACKAGES = (
    "code-contracts", "curriculum-contracts", "practice-checks", "practice-contracts", "pty-auth",
)
ROOTS = (
    "app/apps/runner/dist",
    "app/apps/runner/src",
    *(f"app/packages/{name}/src" for name in SOURCE_PACKAGES),
)
MARKER = "app/.zoebuild-runner-source-overlay"
PARENTS = {str(parent) for root in ROOTS for parent in pathlib.PurePosixPath(root).parents}


def workspace_contract(root):
    root = pathlib.Path(root)
    paths = {"@zoeskoul/runner": root / "apps/runner"}
    paths.update({f"@zoeskoul/{name}": root / "packages" / name for name in SOURCE_PACKAGES + COMPILED_PACKAGES})
    pending = ["@zoeskoul/runner"]
    seen = set()
    files = {root / name for name in ("package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json")}
    while pending:
        name = pending.pop()
        if name in seen:
            continue
        seen.add(name)
        directory = paths[name]
        manifest = directory / "package.json"
        metadata = json.loads(manifest.read_text())
        if metadata.get("name") != name:
            raise ValueError("Workspace package identity changed")
        files.add(manifest)
        files.update(directory.glob("tsconfig*.json"))
        for section in ("dependencies", "optionalDependencies"):
            for dependency, version in metadata.get(section, {}).items():
                if str(version).startswith("workspace:") or dependency in paths:
                    if dependency not in paths:
                        raise ValueError("Workspace closure changed; full build required")
                    pending.append(dependency)
        if name.removeprefix("@zoeskoul/") in COMPILED_PACKAGES:
            source = directory / "src"
            if not source.is_dir():
                raise ValueError("Compiled dependency source missing")
            for file in source.rglob("*"):
                if file.is_symlink():
                    raise ValueError("Compiled dependency symlink refused")
                if file.is_file() and file.name != ".DS_Store":
                    files.add(file)
    if seen != set(paths):
        raise ValueError("Workspace closure changed; full build required")
    digest = hashlib.sha256()
    for file in sorted(files):
        if not file.is_file() or file.is_symlink():
            raise ValueError("Workspace contract file missing or unsafe")
        digest.update(str(file.relative_to(root)).encode() + b"\0")
        digest.update(hashlib.sha256(file.read_bytes()).digest())
    return digest.hexdigest()


def extract(archive, destination):
    names = set()
    total_size = 0
    with tarfile.open(archive, "r:") as overlay:
        for member in overlay:
            path = pathlib.PurePosixPath(member.name)
            name = str(path)
            if (
                path.is_absolute() or ".." in path.parts or name in names
                or not (member.isfile() or member.isdir())
                or not (
                    (name in PARENTS and member.isdir())
                    or (name == MARKER and member.isfile())
                    or any((name == root and member.isdir()) or name.startswith(root + "/") for root in ROOTS)
                )
            ):
                raise ValueError("Invalid source overlay member")
            names.add(name)
            total_size += member.size
            if len(names) > 15000 or total_size > 64 * 1024 * 1024:
                raise ValueError("Source overlay exceeds bounds")
            target = destination / path
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with overlay.extractfile(member) as source, target.open("xb") as output:
                    shutil.copyfileobj(source, output)
                target.chmod(0o755 if member.mode & 0o111 else 0o644)
    for name in [MARKER, f"{ROOTS[0]}/server.js", f"{ROOTS[1]}/server.ts", *(f"{root}/index.ts" for root in ROOTS[2:])]:
        if not (destination / name).is_file():
            raise ValueError("Source overlay is incomplete")


if __name__ == "__main__":
    if sys.argv[1:] == ["source-packages"]:
        print(" ".join(SOURCE_PACKAGES))
    elif sys.argv[1:] == ["roots"]:
        print(" ".join(ROOTS))
    elif len(sys.argv) == 3 and sys.argv[1] == "contract":
        print(workspace_contract(sys.argv[2]))
    else:
        extract(sys.argv[1], pathlib.Path(sys.argv[2]))
