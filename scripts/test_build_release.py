"""Synthetic desktop-pet manifests and archives. No network or actual executable is used."""
from __future__ import annotations

import hashlib
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from scripts import build_release as release


class PetReleaseTests(unittest.TestCase):
    def test_versions_and_exclusive_upper_bound(self):
        versions = ["0.2.0-1", "0.2.0-alpha", "0.2.0-alpha.1", "0.2.0-alpha.10",
                    "0.2.0-beta.1", "0.2.0", "0.2.1", "0.10.0", "1.0.0"]
        for a, left in enumerate(versions):
            self.assertEqual(release.normalize_version("v" + left), left)
            for b, right in enumerate(versions):
                self.assertEqual(release.compare_versions(left, right), (a > b) - (a < b))
            for first, last in [(0, 5), (2, 6), (4, 8)]:
                manifest = dict(release.PET_MANIFEST, min_app_version=versions[first], max_app_version=versions[last])
                if first <= a < last:
                    self.assertEqual(release.validate_pet_manifest(manifest, left), manifest)
                else:
                    with self.assertRaises(ValueError):
                        release.validate_pet_manifest(manifest, left)
        for value in ["0.2.3-rc.", "0.2.3-.rc", "0.2.3-rc..1", "0.2.3-01", "01.2.3"]:
            with self.assertRaises(ValueError, msg=value):
                release.validate_pet_manifest(dict(release.PET_MANIFEST, version=value))

    def test_role_packs_match_their_own_file_names_and_bytes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "payload"
            source.mkdir()
            for name in (*release.REQUIRED_FILES, "coreclr.dll"):
                (source / name).write_bytes(b"fixture")
            roles = list(release.CHARACTER_PATHS.values())
            for role in roles:
                pet = source / "resources" / "pet"
                (pet / role).mkdir(parents=True)
                (pet / (role + ".lps")).write_bytes(role.encode())
                for image in ["z.png", "A.png", "示例.png"]:
                    (pet / role / image).write_bytes(b"fixture")
            files = [p for p in (source / "resources").rglob("*") if p.is_file()]
            (source / release.PET_RESOURCES_MANIFEST).write_text(json.dumps({
                "revision": "a" * 40, "resource_files": len(files),
                "resource_bytes": sum(p.stat().st_size for p in files),
            }), encoding="utf-8")
            with patch.multiple(release, PET_PACK_PATH=root / "full.zip", PET_HOST_PACK_PATH=root / "host.zip"):
                release.package_pet_payload(source)
            with zipfile.ZipFile(root / "host.zip") as host:
                self.assertFalse(any(p.startswith("resources/") for p in host.namelist()))
            for role in [None, *roles]:
                archive = next(root.glob(f"*-{role}-*.zip")) if role else root / "full.zip"
                with zipfile.ZipFile(archive) as pack:
                    manifest = json.loads(pack.read(release.PACK_MANIFEST))
                    names = sorted(n for n in pack.namelist() if n.startswith("resources/"))
                    if role:
                        self.assertEqual(manifest["installed_characters"], [role])
                        self.assertEqual(manifest["resources"], manifest["character_resources"][role])
                        self.assertTrue(all(n.startswith(f"resources/pet/{role}/")
                                            or n == f"resources/pet/{role}.lps" for n in names))
                    identity = manifest["resources"]
                    self.assertEqual(identity["files"], 4 if role else 12)
                    self.assertEqual(len(names), identity["files"])
                    self.assertEqual(sum(len(pack.read(n)) for n in names), identity["bytes"])
                    data = b"".join(n.removeprefix("resources/").encode() + b"\0" + pack.read(n) for n in names)
                    self.assertEqual(hashlib.sha256(data).hexdigest(), identity["sha256"])
