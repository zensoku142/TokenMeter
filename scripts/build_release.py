"""Build the optional C# pet payload and preserve the 1.x build command entry point."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import zipfile
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP_VERSION = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
PET_PROTOCOL = 1
PET_RELEASE_ASSET_TEMPLATE = "TokenMeter-Pet-v{version}-x64.zip"
PET_HOST_RELEASE_ASSET_TEMPLATE = "TokenMeter-Pet-Host-v{version}-x64.zip"
PET_CHARACTER_ASSET_TEMPLATE = "TokenMeter-Pet-{character}-v{version}-x64.zip"
PET_EXECUTABLE = "TokenMeter.Pet.exe"
PACK_MANIFEST = "extension.json"
REQUIRED_FILES = (
    PET_EXECUTABLE, "TokenMeter.Pet.dll", "TokenMeter.Pet.deps.json",
    "TokenMeter.Pet.runtimeconfig.json", "VPet-Simulator.Core.dll",
)
CHARACTER_PATHS = {"vpet": "vup", "whale": "whale", "bailong": "bailong"}
# 桌宠版本只来自自己的清单，普通主程序发版不会重新编号或构建扩展。
PET_MANIFEST = json.loads((ROOT / "pet_host" / PACK_MANIFEST).read_text(encoding="utf-8"))
PET_PACK_PATH = ROOT / "dist-pet" / PET_RELEASE_ASSET_TEMPLATE.format(version=PET_MANIFEST["version"])
PET_HOST_PACK_PATH = ROOT / "dist-pet" / PET_HOST_RELEASE_ASSET_TEMPLATE.format(version=PET_MANIFEST["version"])
PET_RESOURCES_MANIFEST = "resources-manifest.json"
_SEMVER_RE = re.compile(
    r"^v?(?P<major>0|[1-9]\d*)\.(?P<minor>0|[1-9]\d*)\.(?P<patch>0|[1-9]\d*)"
    r"(?:-(?P<prerelease>[0-9A-Za-z.-]+))?$"
)


@dataclass(frozen=True)
class SemVer:
    major: int
    minor: int
    patch: int
    prerelease: tuple[str | int, ...] = ()

    @classmethod
    def parse(cls, value: str) -> "SemVer":
        match = _SEMVER_RE.match(value.strip())
        if not match:
            raise ValueError(f"invalid semantic version: {value}")
        prerelease = match.group("prerelease")
        parts: list[str | int] = []
        if prerelease:
            for item in prerelease.split("."):
                parts.append(int(item) if item.isdigit() else item.lower())
        return cls(
            major=int(match.group("major")),
            minor=int(match.group("minor")),
            patch=int(match.group("patch")),
            prerelease=tuple(parts),
        )

    def __lt__(self, other: "SemVer") -> bool:
        if (self.major, self.minor, self.patch) != (other.major, other.minor, other.patch):
            return (self.major, self.minor, self.patch) < (
                other.major,
                other.minor,
                other.patch,
            )
        if not self.prerelease and other.prerelease:
            return False
        if self.prerelease and not other.prerelease:
            return True
        return _compare_prerelease(self.prerelease, other.prerelease) < 0

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, SemVer):
            return NotImplemented
        return (
            self.major,
            self.minor,
            self.patch,
            self.prerelease,
        ) == (
            other.major,
            other.minor,
            other.patch,
            other.prerelease,
        )

    def normalized(self) -> str:
        base = f"{self.major}.{self.minor}.{self.patch}"
        if not self.prerelease:
            return base
        suffix = ".".join(str(item) for item in self.prerelease)
        return f"{base}-{suffix}"


def _compare_prerelease(left: tuple[str | int, ...], right: tuple[str | int, ...]) -> int:
    for left_item, right_item in zip(left, right):
        if left_item == right_item:
            continue
        if isinstance(left_item, int) and isinstance(right_item, int):
            return -1 if left_item < right_item else 1
        if isinstance(left_item, int):
            return -1
        if isinstance(right_item, int):
            return 1
        return -1 if str(left_item) < str(right_item) else 1
    if len(left) == len(right):
        return 0
    return -1 if len(left) < len(right) else 1


def normalize_version(value: str) -> str:
    return SemVer.parse(value).normalized()


def compare_versions(local_version: str, remote_version: str) -> int:
    local = SemVer.parse(local_version)
    remote = SemVer.parse(remote_version)
    if local == remote:
        return 0
    return -1 if local < remote else 1


def validate_pet_manifest(manifest: object, app_version: str = APP_VERSION) -> dict:
    if not isinstance(manifest, dict):
        raise ValueError("桌宠扩展版本清单无效")
    if (type(manifest.get("protocol")) is not int
            or manifest["protocol"] != PET_PROTOCOL or manifest.get("platform") != "win-x64"):
        raise ValueError("桌宠扩展包与当前版本不兼容")
    version = manifest.get("version")
    minimum = manifest.get("min_app_version")
    maximum = manifest.get("max_app_version")
    if not isinstance(version, str) or not isinstance(minimum, str):
        raise ValueError("桌宠扩展版本清单无效")
    if normalize_version(version) != version:
        raise ValueError("桌宠扩展版本号无效")
    # 扩展有独立版本；主程序只需处于兼容区间，max_app_version 为不包含的上界。
    if compare_versions(app_version, minimum) < 0:
        raise ValueError("桌宠扩展包与当前版本不兼容")
    if maximum is not None and (not isinstance(maximum, str)
                               or compare_versions(app_version, maximum) >= 0):
        raise ValueError("桌宠扩展包与当前版本不兼容")
    resources = manifest.get("resources")
    if resources is not None and (
        not isinstance(resources, dict)
        or not isinstance(resources.get("revision"), str)
        or not re.fullmatch(r"[0-9a-f]{40}", resources["revision"])
        or type(resources.get("files")) is not int or resources["files"] <= 0
        or type(resources.get("bytes")) is not int or resources["bytes"] <= 0
        or not isinstance(resources.get("sha256"), str)
        or not re.fullmatch(r"[0-9a-f]{64}", resources["sha256"])
    ):
        raise ValueError("桌宠扩展资源清单无效")
    return dict(manifest)


def validate_payload(directory: Path) -> None:
    if not all((directory / name).is_file() for name in REQUIRED_FILES):
        raise ValueError("桌宠扩展包缺少必要文件")
    manifest_path = directory / PACK_MANIFEST
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {}
    if not isinstance(manifest, dict):
        raise ValueError("桌宠角色清单无效")
    characters = manifest.get("installed_characters", ["vup"])
    if (not isinstance(characters, list) or not characters
            or any(not isinstance(role, str) or role not in CHARACTER_PATHS.values() for role in characters)
            or len(set(characters)) != len(characters)):
        raise ValueError("桌宠角色清单无效")
    for role in characters:
        if (not (directory / f"resources/pet/{role}.lps").is_file()
                or not any((directory / "resources/pet" / role).rglob("*.png"))):
            raise ValueError("桌宠扩展包缺少动画资源")


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _resource_identity(resources: Path, revision: str, character: str | None = None) -> dict:
    files = [path for path in resources.rglob("*") if path.is_file() and (
        character is None or path.relative_to(resources).parts[:2] == ("pet", character)
        or path.relative_to(resources).as_posix() == f"pet/{character}.lps"
    )]
    resource_hash = hashlib.sha256()
    for path in sorted(files, key=lambda item: item.relative_to(resources).as_posix()):
        # 路径参与摘要，避免同样内容被移动到另一动画槽位后仍误判为可复用资源。
        resource_hash.update(path.relative_to(resources).as_posix().encode("utf-8"))
        resource_hash.update(b"\0")
        with path.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                resource_hash.update(chunk)
    return {
        "revision": revision,
        "files": len(files),
        "bytes": sum(path.stat().st_size for path in files),
        "sha256": resource_hash.hexdigest(),
    }


def _pet_manifest(source: Path) -> dict:
    manifest = validate_pet_manifest(PET_MANIFEST)
    report = json.loads((source / PET_RESOURCES_MANIFEST).read_text(encoding="utf-8"))
    revision = report.get("revision")
    expected = _resource_identity(source / "resources", revision)
    if (not isinstance(expected["revision"], str)
            or len(expected["revision"]) != 40
            or any(character not in "0123456789abcdef" for character in expected["revision"])
            or report.get("resource_files") != expected["files"]
            or report.get("resource_bytes") != expected["bytes"]):
        raise ValueError("Pet resources manifest does not match the packaged resources")
    roles = {role: identity for role in ("vup", "whale", "bailong")
             if (identity := _resource_identity(source / "resources", revision, role))["files"] > 0}
    return {**manifest, "resources": expected, "character_resources": roles}


def _write_pet_archive(source: Path, destination: Path, manifest: dict, *,
                       include_resources: bool, character: str | None = None) -> None:
    temporary = destination.with_suffix(".zip.tmp")
    try:
        with zipfile.ZipFile(temporary, "w", zipfile.ZIP_DEFLATED) as pack:
            for path in sorted(source.rglob("*")):
                relative = path.relative_to(source)
                if character is not None and relative.parts[:2] == ("resources", "pet"):
                    if relative.as_posix() != f"resources/pet/{character}.lps" and relative.parts[:3] != (
                            "resources", "pet", character):
                        continue
                if (path.is_file() and path.name != PACK_MANIFEST
                        and (include_resources or relative.parts[0] != "resources")
                        and (character is None or path.name != PET_RESOURCES_MANIFEST)):
                    pack.write(path, relative.as_posix())
            if character is not None:
                identity = manifest["resources"]
                pack.writestr(PET_RESOURCES_MANIFEST, json.dumps({
                    "revision": identity["revision"], "resource_files": identity["files"],
                    "resource_bytes": identity["bytes"],
                }, indent=2))
            pack.writestr(PACK_MANIFEST, json.dumps(manifest, ensure_ascii=False, indent=2))
        temporary.replace(destination)
    finally:
        temporary.unlink(missing_ok=True)


def package_pet_payload(source: Path) -> Path:
    validate_payload(source)
    manifest = _pet_manifest(source)
    if not (source / "coreclr.dll").is_file():
        raise ValueError("Release pet packs must include the .NET runtime")
    PET_PACK_PATH.parent.mkdir(parents=True, exist_ok=True)
    _write_pet_archive(source, PET_PACK_PATH, manifest, include_resources=True)
    # 旧客户端继续下载完整包；新版客户端确认本地资源版本一致后只下载宿主小包。
    _write_pet_archive(source, PET_HOST_PACK_PATH, manifest, include_resources=False)
    role_packs = []
    for role in manifest["character_resources"]:
        path = PET_PACK_PATH.parent / PET_CHARACTER_ASSET_TEMPLATE.format(
            character=role, version=manifest["version"])
        # 角色包各自包含宿主；首次只下载一个包即可运行，另一个角色可随后单独安装。
        _write_pet_archive(source, path, {**manifest, "resources": manifest["character_resources"][role],
                                          "installed_characters": [role]},
                           include_resources=True, character=role)
        role_packs.append(path)
    manifest_path = PET_PACK_PATH.parent / PACK_MANIFEST
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    # 桌宠发布不依赖主安装器，清单也参与校验以支持小流量检查兼容版本。
    (PET_PACK_PATH.parent / "SHA256SUMS.txt").write_text(
        "".join(f"{_sha256(path)} *{path.name}\n"
                for path in (PET_PACK_PATH, PET_HOST_PACK_PATH, *role_packs, manifest_path)),
        encoding="utf-8",
    )
    return PET_PACK_PATH


def build_pet_pack() -> Path:
    subprocess.run([sys.executable, str(ROOT / "scripts" / "build_vpet.py")], cwd=ROOT, check=True)
    return package_pet_payload(ROOT / "build" / "vpet")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stage", choices=("all", "onedir", "pet", "installer", "smoke", "checksums"), default="all")
    parser.add_argument("--with-vpet", action="store_true")
    parser.add_argument("--skip-smoke-test", action="store_true")
    parser.add_argument("--require-installer", action="store_true")
    args = parser.parse_args()
    if args.stage == "pet":
        build_pet_pack()
        return
    # 兼容已有打包命令。主程序构建由 Tauri 负责，桌宠独立发布仍然复用原版压缩包格式。
    app = ROOT / "dist/TokenMeter/TokenMeter.exe"
    if args.stage in ("all", "onedir"):
        npm = shutil.which("npm.cmd") or shutil.which("npm")
        if not npm:
            raise FileNotFoundError("Node.js and npm are required to build TokenMeter")
        subprocess.run([npm, "run", "tauri", "--", "build", "--no-bundle", "--", "--locked"], cwd=ROOT, check=True)
        app.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / "src-tauri/target/release/TokenMeter.exe", app)
        if args.with_vpet:
            build_pet_pack()
    if args.stage == "smoke":
        subprocess.run([str(app), "--smoke-test"], timeout=45, check=True)
    if args.stage in ("all", "installer"):
        subprocess.run(["node", "scripts/package-desktop.mjs"], cwd=ROOT, check=True)
    if args.stage == "checksums":
        setup = ROOT / "dist-installer" / f"TokenMeter-Setup-v{APP_VERSION}-x64.exe"
        if setup.exists() or args.require_installer:
            setup.with_name("SHA256SUMS.txt").write_text(f"{_sha256(setup)} *{setup.name}\n", encoding="utf-8")


if __name__ == "__main__":
    main()
