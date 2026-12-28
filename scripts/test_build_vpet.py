"""Check the local animation staging rules using isolated synthetic resources."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image

from scripts import build_vpet as build


class AnimationStagingTests(unittest.TestCase):
    def test_frame_counts_are_local_to_each_folder_and_build(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "source"
            vup = source / build.CORE_MOD / "pet/vup"
            frames = vup / "Default/中文"
            frames.mkdir(parents=True)
            (vup / "Default/readme.txt").write_bytes(b"keep")
            (vup.parent / "vup.lps").write_text("default:\nwork:excluded", encoding="utf-8")
            (root / "pet_host/whale/webm").mkdir(parents=True)
            for file in ["whale.lps", "THIRD_PARTY_NOTICES.md", "LICENSE", "README.md"]:
                (root / "pet_host" / file).write_bytes(b"fixture")
            Image.new("RGBA", (500, 200)).save(frames / "first.png")
            output = root / "out"
            with patch.multiple(build, ROOT=root, SOURCE=source, OUTPUT=output,
                                VENDORED_SOURCE=root / "pet_host", ANIMATION_DIRS=("Default",)), \
                    patch.object(build, "stage_bailong_resources"), \
                    patch.object(build, "_single_frame", wraps=build._single_frame) as count:
                for n in [1, 2, 12, 1]:
                    for file in frames.glob("extra*.png"):
                        file.unlink()
                    for i in range(n - 1):
                        Image.new("RGB", (64, 32)).save(frames / f"extra{i}.png")
                    count.reset_mock()
                    report = build.stage_resources()
                    count.assert_called_once_with(frames)
                    staged = output / "resources/pet/vup/Default"
                    self.assertEqual((staged / "readme.txt").read_bytes(), b"keep")
                    with Image.open(staged / "中文/first.png") as image:
                        self.assertEqual(image.size, (500, 200) if n == 1 else (250, 100))
                    for file in frames.glob("extra*.png"):
                        self.assertEqual((staged / "中文" / file.name).read_bytes(), file.read_bytes())
                    sizes = [p.stat().st_size for p in (output / "resources").rglob("*") if p.is_file()]
                    self.assertEqual((report["resource_files"], report["resource_bytes"]), (len(sizes), sum(sizes)))
