"""Offline unit tests for scripts/dev.py deterministic per-platform venv and stamp handling.

Run with: python -m unittest scripts/test_dev.py
Uses temporary directories and mocked subprocess calls only.
"""

import importlib.util
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

DEV_PATH = Path(__file__).with_name("dev.py")
SPEC = importlib.util.spec_from_file_location("devtunnel_scripts_dev", DEV_PATH)
assert SPEC and SPEC.loader
dev = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(dev)


def _make_workspace(root: Path) -> Path:
    (root / "backend").mkdir(parents=True, exist_ok=True)
    req = root / "backend/requirements.txt"
    req.write_text("fastapi==0.170.2\n")
    dashboard = root / "apps/dashboard"
    (dashboard / "node_modules").mkdir(parents=True, exist_ok=True)
    (dashboard / "package-lock.json").write_text("{}")
    (dashboard / "node_modules/.package-lock.json").write_text("{}")
    return req


def _make_venv(venv_dir: Path, *, windows: bool, cfg: str = "original\n") -> Path:
    py = dev.venv_python(venv_dir, windows=windows)
    py.parent.mkdir(parents=True, exist_ok=True)
    py.write_text(f"{'windows' if windows else 'posix'}-py\n")
    (venv_dir / "pyvenv.cfg").write_text(cfg)
    return py


def _make_mixed_legacy_venv(root: Path) -> tuple[Path, dict[Path, tuple[str, int]]]:
    legacy = root / ".venv"
    win_py = legacy / "Scripts/python.exe"
    posix_py = legacy / "bin/python"
    win_py.parent.mkdir(parents=True, exist_ok=True)
    posix_py.parent.mkdir(parents=True, exist_ok=True)
    cfg = legacy / "pyvenv.cfg"
    stamp = legacy / ".requirements-installed"
    files = {
        win_py: "legacy-win-python\n",
        posix_py: "legacy-posix-python\n",
        cfg: "legacy-mixed-cfg\n",
        stamp: "legacy-stamp\n",
    }
    snapshot: dict[Path, tuple[str, int]] = {}
    for path, content in files.items():
        path.write_text(content)
        os.utime(path, (2000, 2000))
        snapshot[path] = (content, path.stat().st_mtime_ns)
    return legacy, snapshot


class SelectVenvTests(unittest.TestCase):
    def test_fresh_independent_platform_selections(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertEqual(dev.select_venv(root, platform="win32"), root / ".venv-win32")
            self.assertEqual(dev.select_venv(root, platform="linux"), root / ".venv-linux")
            self.assertEqual(dev.select_venv(root, platform="darwin"), root / ".venv-darwin")
            # Different paths even when nothing exists yet (safe for simultaneous first start).
            paths = {dev.select_venv(root, platform=p) for p in ("win32", "linux", "darwin")}
            self.assertEqual(len(paths), 3)
            self.assertNotIn(root / ".venv", paths)

    def test_mixed_legacy_venv_is_never_selected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            legacy, _ = _make_mixed_legacy_venv(root)
            for plat in ("win32", "linux", "darwin"):
                selected = dev.select_venv(root, platform=plat)
                self.assertEqual(selected, root / f".venv-{plat}")
                self.assertNotEqual(selected, legacy)

    def test_linux_and_macos_are_separated(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _make_venv(root / ".venv-linux", windows=False, cfg="linux\n")
            self.assertEqual(dev.select_venv(root, platform="darwin"), root / ".venv-darwin")
            self.assertEqual(dev.select_venv(root, platform="linux"), root / ".venv-linux")

            _make_venv(root / ".venv-darwin", windows=False, cfg="darwin\n")
            self.assertEqual(dev.select_venv(root, platform="linux"), root / ".venv-linux")
            self.assertEqual(dev.select_venv(root, platform="darwin"), root / ".venv-darwin")


class PrepareVenvAndStampTests(unittest.TestCase):
    def _run_prepare(
        self,
        root: Path,
        *,
        platform: str,
        fail_pip: bool = False,
    ) -> tuple[list[tuple[object, ...]], list[Path]]:
        is_windows = platform == "win32"
        calls: list[tuple[object, ...]] = []
        created: list[Path] = []

        def fake_create(target: Path, with_pip: bool = False) -> None:
            self.assertTrue(with_pip)
            created.append(Path(target))
            _make_venv(Path(target), windows=is_windows, cfg=f"{platform}\n")

        def fake_run(*cmd: object, **kw: object) -> None:
            calls.append(cmd)
            if fail_pip and len(cmd) >= 3 and cmd[1] == "-m" and cmd[2] == "pip":
                raise SystemExit("simulated pip failure")

        with (
            patch.object(dev, "run", side_effect=fake_run),
            patch.object(dev.venv, "create", side_effect=fake_create),
            patch.object(dev.shutil, "which", return_value="/usr/bin/fake"),
        ):
            dev.prepare({}, docker=False, root=root, platform=platform)
        return calls, created

    def test_mixed_legacy_venv_left_untouched_across_all_platforms(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            req = _make_workspace(root)
            os.utime(req, (1000, 1000))
            _, snapshot = _make_mixed_legacy_venv(root)

            for plat, rel_py in (
                ("win32", ".venv-win32/Scripts/python.exe"),
                ("linux", ".venv-linux/bin/python"),
                ("darwin", ".venv-darwin/bin/python"),
            ):
                calls, created = self._run_prepare(root, platform=plat)
                expected_venv = root / f".venv-{plat}"
                expected_py = root / rel_py
                self.assertEqual(created, [expected_venv])
                pip_calls = [c for c in calls if len(c) >= 3 and c[1] == "-m" and c[2] == "pip"]
                alembic_calls = [c for c in calls if len(c) >= 3 and c[1] == "-m" and c[2] == "alembic"]
                self.assertEqual(len(pip_calls), 1)
                self.assertEqual(pip_calls[0][0], expected_py)
                self.assertEqual(alembic_calls[0][0], expected_py)
                self.assertTrue((expected_py.parent / ".requirements-installed").exists())

            # Verify every file in legacy .venv is unchanged (content and mtime).
            for path, (content, mtime_ns) in snapshot.items():
                self.assertTrue(path.exists(), f"{path} was removed")
                self.assertEqual(path.read_text(), content)
                self.assertEqual(path.stat().st_mtime_ns, mtime_ns)

    def test_linux_and_macos_do_not_share_venv_or_stamp(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            req = _make_workspace(root)
            os.utime(req, (1000, 1000))

            calls_linux, created_linux = self._run_prepare(root, platform="linux")
            self.assertEqual(created_linux, [root / ".venv-linux"])
            self.assertEqual(len([c for c in calls_linux if len(c) >= 3 and c[1] == "-m" and c[2] == "pip"]), 1)

            calls_darwin, created_darwin = self._run_prepare(root, platform="darwin")
            self.assertEqual(created_darwin, [root / ".venv-darwin"])
            self.assertEqual(len([c for c in calls_darwin if len(c) >= 3 and c[1] == "-m" and c[2] == "pip"]), 1)

            # Second run on Linux skips pip install without affecting macOS.
            calls_linux_2, created_linux_2 = self._run_prepare(root, platform="linux")
            self.assertEqual(created_linux_2, [])
            self.assertEqual([c for c in calls_linux_2 if len(c) >= 3 and c[1] == "-m" and c[2] == "pip"], [])
            self.assertTrue((root / ".venv-darwin/bin/.requirements-installed").exists())

    def test_stale_venv_root_stamp_does_not_skip_pip_install(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            req = _make_workspace(root)
            venv_dir = root / ".venv-linux"
            py = _make_venv(venv_dir, windows=False)
            stale_stamp = venv_dir / ".requirements-installed"
            stale_stamp.write_text("old")
            os.utime(req, (1000, 1000))
            os.utime(stale_stamp, (2000, 2000))

            calls, created = self._run_prepare(root, platform="linux")
            self.assertEqual(created, [])
            self.assertEqual(len([c for c in calls if len(c) >= 3 and c[1] == "-m" and c[2] == "pip"]), 1)
            self.assertTrue((py.parent / ".requirements-installed").exists())

    def test_newer_requirements_retriggers_pip_install(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            req = _make_workspace(root)
            venv_dir = root / ".venv-linux"
            py = _make_venv(venv_dir, windows=False)
            stamp = py.parent / ".requirements-installed"
            stamp.write_text("")
            os.utime(stamp, (1000, 1000))
            os.utime(req, (2000, 2000))

            calls, _ = self._run_prepare(root, platform="linux")
            self.assertEqual(len([c for c in calls if len(c) >= 3 and c[1] == "-m" and c[2] == "pip"]), 1)

    def test_failed_pip_install_does_not_write_stamp_and_retries(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            _make_workspace(root)
            venv_dir = root / ".venv-linux"

            with self.assertRaises(SystemExit):
                self._run_prepare(root, platform="linux", fail_pip=True)
            self.assertFalse((venv_dir / "bin/.requirements-installed").exists())

            calls, created = self._run_prepare(root, platform="linux", fail_pip=False)
            self.assertEqual(created, [])
            self.assertEqual(len([c for c in calls if len(c) >= 3 and c[1] == "-m" and c[2] == "pip"]), 1)
            self.assertTrue((venv_dir / "bin/.requirements-installed").exists())


class MakefileConsistencyTests(unittest.TestCase):
    def test_makefile_uses_platform_interpreter_and_supports_overrides(self) -> None:
        text = Path(__file__).resolve().parents[1].joinpath("Makefile").read_text(encoding="utf-8")
        # No target may hardcode POSIX bin/python under $(VENV) or legacy .venv.
        self.assertNotIn("$(VENV)/bin/python", text.split("endif", 1)[1])
        self.assertNotIn(".venv/bin/python", text)
        # Windows branch selects .venv-win32 and Scripts/python.exe; POSIX selects bin/python.
        self.assertIn("VENV ?= .venv-win32", text)
        self.assertIn("PYTHON ?= $(VENV)/Scripts/python.exe", text)
        self.assertIn("VENV ?= $(if $(filter Darwin,$(UNAME_S)),.venv-darwin,.venv-linux)", text)
        self.assertIn("PYTHON ?= $(VENV)/bin/python", text)
        # Backend, production, and bench targets all dispatch through $(PYTHON).
        self.assertIn('cd backend && "$(abspath $(PYTHON))" -m pytest', text)
        self.assertIn('"$(PYTHON)" tests/production/smoke.py', text)
        self.assertIn('"$(PYTHON)" tests/production/smoke.py --bench', text)


if __name__ == "__main__":
    unittest.main()
