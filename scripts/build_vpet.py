"""Build the optional vendored VPet host and a pinned default resource pack."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import xml.etree.ElementTree as ET
from functools import cache, partial
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
VENDORED_SOURCE = ROOT / "third_party" / "VPet"
# 保留旧缓存位置以复用已下载的动画；核心源码只从仓库内编译。
SOURCE = ROOT / "build" / "vpet-upstream"
OUTPUT = ROOT / "build" / "vpet"
UPSTREAM = "https://github.com/LorisYounger/VPet.git"
REVISION = "b6f7b00363529bafe3e7fc14bf51e17640941691"
CORE_MOD = Path("VPet-Simulator.Windows/mod/0000_core")
# 保留鼠标互动与自主移动/待机的完整动画，移除投喂、睡眠、工作、升级及养成状态资源。
ANIMATION_DIRS = (
    "Default",
    "MOVE",
    "Raise",
    "Say",
    "SideHide_Left_Main",
    "SideHide_Left_Rise",
    "SideHide_Right_Main",
    "SideHide_Right_Rise",
    "StartUP",
    "State",
    "Touch_Body",
    "Touch_Head",
    "IDEL",
)
ANIMATION_RESOLUTION = 250
CUSTOM_WEBM_SAMPLE = "待机呼吸休闲.webm"
WHALE_ANIMATION_FILTER = "fps=15,crop=iw*3/4:ih,scale=250:188:flags=lanczos,format=rgba,pad=250:250:0:62:color=black@0"


def run(*args: str, cwd: Path = ROOT, env=None) -> None:
    subprocess.run(list(args), cwd=cwd, env=env, check=True)


def source_revision() -> str:
    return subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=SOURCE, text=True).strip()


def ensure_source() -> None:
    if not SOURCE.exists():
        SOURCE.parent.mkdir(parents=True, exist_ok=True)
        run(
            "git",
            "clone",
            "--depth",
            "1",
            "--filter=blob:none",
            "--sparse",
            "--no-checkout",
            UPSTREAM,
            str(SOURCE),
        )
        run("git", "fetch", "--depth", "1", "origin", REVISION, cwd=SOURCE)
        run("git", "checkout", "--detach", REVISION, cwd=SOURCE)
    if source_revision() != REVISION:
        raise RuntimeError(f"Expected upstream {REVISION}; refusing to alter an existing checkout")
    needed = [str(CORE_MOD / "pet/vup" / name) for name in ANIMATION_DIRS]
    # 已下载的完整调研源码可直接使用，不改变其稀疏检出配置。
    if not all((SOURCE / path).exists() for path in needed):
        run("git", "sparse-checkout", "set", *needed, cwd=SOURCE)


def _single_frame(folder: Path) -> bool:
    return len(list(folder.glob("*.png"))) == 1


def copy_animation_frame(source: str, destination: str, *, single_frame=_single_frame) -> str:
    # 单帧目录由内核直接显示原图；只有多帧动画才会在运行时缩到 250px。
    if not source.lower().endswith(".png") or single_frame(Path(source).parent):
        return shutil.copy2(source, destination)
    with Image.open(source) as frame:
        if frame.width <= ANIMATION_RESOLUTION:
            return shutil.copy2(source, destination)
        # 宿主始终以 250px 构建帧缓存；发布原始 1000px 图片只增加下载和首次解码成本。
        height = round(frame.height * ANIMATION_RESOLUTION / frame.width)
        frame.resize((ANIMATION_RESOLUTION, height), Image.Resampling.LANCZOS).save(
            destination, format="PNG", optimize=True)
    return destination


def stage_bailong_resources(pet: Path, converter: str) -> None:
    source = ROOT / "pet_host/bailong"
    target = pet / "bailong"
    target.mkdir()
    shutil.copy2(ROOT / "pet_host/bailong.lps", pet / "bailong.lps")
    for name in ("actions.json", "ASSETS.md", "UPSTREAM-README.md", "portrait.png"):
        shutil.copy2(source / name, target / name)
    catalog = json.loads((source / "actions.json").read_text(encoding="utf-8"))
    items = [catalog["idle"], *catalog["additionalIdleAnimations"], *catalog["variants"],
             catalog["dragAnimation"], catalog["landingAnimation"], catalog["quotaAnimation"],
             *filter(None, catalog["workAnimations"]), *catalog["movementAnimations"]]
    animations = target / "animations"
    animations.mkdir()
    for item in items:
        identifier = item["id"]
        file = source / "webm" / Path(item["playbackFile"]).name
        scale = item.get("renderScale", 1)
        offset = item.get("renderOffset", [0, 0])
        pixels = round(250 * scale)
        x = (250 - pixels) / 2 + 250 * offset[0]
        y = 250 - pixels + 250 * offset[1]
        # 使用上游清单的底部居中、缩放和位移；固定画布取景，避免动作切换时人物跳动。
        filters = (f"fps=15,scale={pixels}:{pixels}:flags=lanczos,format=rgba,"
                   f"pad=750:750:250:250:color=black@0,crop=250:250:{round(250-x)}:{round(250-y)}")
        run(converter, "-y", "-loglevel", "error", "-c:v", "libvpx-vp9", "-i", str(file),
            "-vf", filters, "-plays", "0", "-f", "apng", str(animations / (identifier + ".png")))
    with Image.open(source / "portrait.png") as image:
        image.resize((250, 250), Image.Resampling.LANCZOS).save(target / "idle-first.png")
    lines = []

    def slot(name: str, file: str, graph: str, part: str = "Single") -> None:
        # LinePutScript 用正斜杠表示转义（如 /id），资源子目录必须使用 Windows 分隔符。
        file = file.replace("/", "\\")
        lines.append(f"apnganimation#bailong.{name}:|path#{file}:|graph#{graph}:|animat#{part}:|")

    for item in items:
        slot("action." + item["id"], "animations/" + item["id"] + ".png", "Common")
    slot("idle", "animations/idle.png", "Default")
    slot("startup", "animations/01.png", "StartUP")
    for item in catalog["additionalIdleAnimations"]:
        slot("idle." + item["id"], "animations/" + item["id"] + ".png", "Idel")
    for name, graph, loop, end in (
        ("head", "Touch_Head", "08", None), ("body", "Touch_Body", "26", None),
        ("drag", "Raised_Static", "drag", "landing"),
        ("say", "Say", "idle", None),
        ("move.left", "Move", "move01left", "landing"),
        ("move.right", "Move", "move01right", "landing"),
        ("side.left", "SideHide_Left_Main", "idle", None),
        ("side.right", "SideHide_Right_Main", "idle", None),
        ("rise.left", "SideHide_Left_Rise", "idle", None),
        ("rise.right", "SideHide_Right_Rise", "idle", None),
    ):
        # 复用原宿主的起始/循环/结束协议，静止过渡帧仅用于进入动作和恢复站姿，不新增对话系统。
        slot(name, "idle-first.png", graph, "A_Start")
        slot(name, f"animations/{loop}.png", graph, "B_Loop")
        slot(name, f"animations/{end}.png" if end else "idle-first.png", graph, "C_End")
    (target / "info.lps").write_text("\n".join(lines), encoding="utf-8")


def _resource_sizes(folder: Path):
    # 在 Windows 上复用目录枚举返回的文件信息，避免对每帧反复查询类型和大小。
    with os.scandir(folder) as entries:
        for entry in entries:
            if entry.is_dir(follow_symlinks=False):
                yield from _resource_sizes(Path(entry.path))
            elif entry.is_file():
                yield entry.stat().st_size


def stage_resources() -> dict:
    target = OUTPUT / "resources"
    if target.exists():
        # 只清理固定的构建资源目录，避免裁剪清单变化时把旧资源误打进安装包。
        resolved = target.resolve()
        if resolved != OUTPUT / "resources" or target.is_symlink():
            raise RuntimeError("Refusing to clean an unexpected resource directory")
        shutil.rmtree(resolved)
    pet = target / "pet"
    pet.mkdir(parents=True)
    # 一次构建只枚举一次各帧目录。下一次构建重新计数，不能沿用增删图片前的判断。
    copy_frame = partial(copy_animation_frame, single_frame=cache(_single_frame))
    for name in ANIMATION_DIRS:
        shutil.copytree(SOURCE / CORE_MOD / "pet/vup" / name, pet / "vup" / name,
                        copy_function=copy_frame)
    lines = (SOURCE / CORE_MOD / "pet/vup.lps").read_text(encoding="utf-8-sig").splitlines()
    # 保留移动和触摸配置，删除工作/学习/玩耍的收益配置，防止入口被意外恢复。
    lines = [line for line in lines if not line.startswith("work:")]
    (pet / "vup.lps").write_text("\n".join(lines), encoding="utf-8")
    shutil.copy2(ROOT / "pet_host/whale.lps", pet / "whale.lps")
    shutil.copytree(ROOT / "pet_host/whale", pet / "whale", ignore=shutil.ignore_patterns("ffmpeg.exe", "FFMPEG-LICENSE.txt"))
    webms = sorted((pet / "whale" / "webm").glob("*.webm"))
    converter = os.environ.get("TOKENMETER_BUILD_FFMPEG") or shutil.which("ffmpeg")
    if webms and not converter:
        raise RuntimeError("FFmpeg is required to build the whale animation resources")
    animations = pet / "whale" / "apng"
    animations.mkdir()
    # 与现有站立帧使用相同比例和脚底基线；固定取景避免逐帧按轮廓缩放造成跳跃、伸展时人物忽大忽小。
    # 复用站立素材的中央 3/4 取景，缩放为 250×188 并在上方补 62px，保持脚底基线。
    for source in webms:
        run(converter, "-y", "-loglevel", "error", "-c:v", "libvpx-vp9", "-i", str(source),
            "-vf", WHALE_ANIMATION_FILTER,
            "-plays", "0", "-f", "apng", str(animations / (source.stem + ".png")))
        # 动作播放使用已转换的 APNG；仅保留一个 WebM 供自定义动画路径的冒烟检查。
        if source.name != CUSTOM_WEBM_SAMPLE:
            source.unlink()
    stage_bailong_resources(pet, converter)
    shutil.copy2(VENDORED_SOURCE / "LICENSE", OUTPUT / "VPet-LICENSE.txt")
    shutil.copy2(VENDORED_SOURCE / "README.md", OUTPUT / "VPet-README.md")
    shutil.copy2(ROOT / "pet_host/THIRD_PARTY_NOTICES.md", OUTPUT / "THIRD_PARTY_NOTICES.md")
    sizes = list(_resource_sizes(target))
    report = {
        "upstream": UPSTREAM,
        "revision": REVISION,
        "animation_directories": ANIMATION_DIRS,
        "resource_bytes": sum(sizes),
        "resource_files": len(sizes),
        "growth_enabled": False,
    }
    (OUTPUT / "resources-manifest.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return report


def write_dependency_notices() -> None:
    # 依赖许可证跟随宿主发布，不能只附 VPet 自身的代码和动画声明。
    assets = json.loads((ROOT / "pet_host/obj/project.assets.json").read_text(encoding="utf-8"))
    names = {name for name, value in assets["libraries"].items() if value["type"] == "package"}
    for framework in assets.get("project", {}).get("frameworks", {}).values():
        for package in framework.get("downloadDependencies", []):
            names.add(package["name"] + "/" + package["version"].strip("[]").split(",")[0].strip())
    target = OUTPUT / "licenses"
    target.mkdir(exist_ok=True)
    dependencies = []
    for name in sorted(names):
        package = ROOT / "build/nuget-packages" / name.lower()
        nuspec = next(package.glob("*.nuspec"), None)
        if nuspec is None:
            continue
        metadata = ET.parse(nuspec).getroot()
        license_node = next(
            (node for node in metadata.iter() if node.tag.rsplit("}", 1)[-1] == "license"), None
        )
        license_value = license_node.text if license_node is not None else "See package metadata"
        folder = target / name.replace("/", "-")
        folder.mkdir(exist_ok=True)
        shutil.copy2(nuspec, folder / nuspec.name)
        for file in package.rglob("*"):
            if file.is_file() and (
                file.name.lower().startswith(
                    ("license", "third-party", "thirdpartynotices", "notice")
                )
            ):
                relative = file.relative_to(package)
                (folder / relative).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(file, folder / relative)
        dependencies.append({"package": name, "license": license_value})
    (OUTPUT / "THIRD_PARTY_DEPENDENCIES.json").write_text(
        json.dumps(dependencies, indent=2), encoding="utf-8"
    )


def main() -> None:
    global OUTPUT
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=OUTPUT, help="Build subdirectory for a side-by-side trial")
    parser.add_argument(
        "--framework-dependent",
        action="store_true",
        help="Use installed .NET 8 Desktop Runtime for local trials",
    )
    parser.add_argument("--resources-only", action="store_true")
    args = parser.parse_args()
    OUTPUT = args.output.resolve()
    # 旁路构建可避免覆盖正在运行的宿主，但所有清理仍必须限制在项目 build 的直接子目录。
    if OUTPUT.parent != (ROOT / "build").resolve() or SOURCE.resolve() == OUTPUT:
        raise ValueError("Output must be a separate direct subdirectory of this project's build directory")
    ensure_source()
    if not args.resources_only:
        env = dict(
            os.environ,
            DOTNET_CLI_HOME=str(ROOT / "build/dotnet-home"),
            NUGET_PACKAGES=str(ROOT / "build/nuget-packages"),
            DOTNET_CLI_TELEMETRY_OPTOUT="1",
            DOTNET_GENERATE_ASPNET_CERTIFICATE="false",
        )
        run(
            "dotnet",
            "publish",
            "pet_host/TokenMeter.Pet.csproj",
            "-c",
            "Release",
            "-r",
            "win-x64",
            "--self-contained",
            "false" if args.framework_dependent else "true",
            "-o",
            str(OUTPUT),
            "-v",
            "minimal",
            env=env,
        )
    report = stage_resources()
    write_dependency_notices()
    report["total_bytes"] = sum(p.stat().st_size for p in OUTPUT.rglob("*") if p.is_file())
    if (OUTPUT / "TokenMeter.Pet.exe").is_file():
        # 源码运行使用最后一次成功构建；旁路构建不应让 main.py 继续启动旧宿主。
        active = ROOT / "build" / "vpet-active.json"
        temporary = active.with_suffix(".json.tmp")
        temporary.write_text(json.dumps({"directory": OUTPUT.name}), encoding="utf-8")
        temporary.replace(active)
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
