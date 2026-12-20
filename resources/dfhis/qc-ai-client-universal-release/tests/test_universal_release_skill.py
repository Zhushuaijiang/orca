#!/usr/bin/env python3
"""Unit tests for qc-ai-client-universal-release skill helpers."""
from __future__ import annotations

import base64
import hashlib
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"


def _load_module(name: str, filename: str):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS_DIR / filename)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


builder = _load_module("build_universal_allinone", "build_universal_allinone.py")
publisher = _load_module("publish_universal_release", "publish_universal_release.py")


class TestBuildHelpers(unittest.TestCase):
    def test_format_and_validate_version_pair(self):
        self.assertEqual(builder.format_display_version("0.2.2612013"), "v0.2_261201.3")
        self.assertEqual(builder.format_display_version("0.2.2612010"), "v0.2_261201.0")
        self.assertEqual(builder.format_display_version("0.2.261201"), "v0.2_261201")
        v, dv = builder.validate_version_pair({"version": "0.2.2612013", "displayVersion": "v0.2_261201.3"})
        self.assertEqual((v, dv), ("0.2.2612013", "v0.2_261201.3"))
        with self.assertRaises(ValueError):
            builder.validate_version_pair({"version": "0.2.2612013", "displayVersion": "v0.2_261201.2"})
        with self.assertRaises(ValueError):
            builder.format_display_version("0.2.2612013b")

    def test_assert_valid_node_modules_rejects_symlink_and_nested(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            real_nm = root / "real_nm"
            real_nm.mkdir()
            client = root / "client"
            client.mkdir()
            (client / "node_modules").symlink_to(real_nm)
            with self.assertRaises(RuntimeError):
                builder.assert_valid_node_modules(client)
            (client / "node_modules").unlink()
            (client / "node_modules" / "node_modules").mkdir(parents=True)
            with self.assertRaises(RuntimeError):
                builder.assert_valid_node_modules(client)
            (client / "node_modules" / "node_modules").rmdir()
            builder.assert_valid_node_modules(client)


class TestPublishHelpers(unittest.TestCase):
    def test_parse_targets_supports_all_and_578_alias(self):
        targets, notes = publisher.parse_targets("all")
        self.assertEqual(targets, ["8001", "3199", "5.178", "18800"])
        self.assertEqual(notes, [])

        targets, notes = publisher.parse_targets("8001,3199,1.10:18800,192.168.5.78")
        self.assertEqual(targets, ["8001", "3199", "18800", "5.178"])
        self.assertEqual(len(notes), 1)
        self.assertIn("192.168.5.178", notes[0])

        with self.assertRaises(ValueError):
            publisher.parse_targets("unknown-env")

    def test_validate_local_bundle_verifies_hashes_and_dirty_flag(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            exe = root / "qc-client-setup-0.2.2612013-universal-allinone.exe"
            payload = b"MZ-synthetic-universal-allinone-bytes"
            exe.write_bytes(payload)
            sha256 = hashlib.sha256(payload).hexdigest()
            sha512 = base64.b64encode(hashlib.sha512(payload).digest()).decode("ascii")
            manifest = {
                "contractVersion": "qc-client-upgrade-artifact.v1",
                "artifact": {
                    "platform": "win",
                    "version": "0.2.2612013",
                    "fileName": exe.name,
                    "size": len(payload),
                    "sha256": sha256,
                    "sha512": sha512,
                },
                "application": {
                    "name": "qc-client-vue3",
                    "version": "0.2.2612013",
                    "buildSha": "a" * 40,
                    "dirty": False,
                    "appAsarSha256": "b" * 64,
                },
            }
            mf = Path(f"{exe}.compatibility-manifest.json")
            mf.write_text(json.dumps(manifest), encoding="utf-8")
            result = publisher.validate_local_bundle(exe, mf)
            self.assertEqual(result["version"], "0.2.2612013")
            self.assertEqual(result["sha256"], sha256)

            manifest["application"]["dirty"] = True
            mf.write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaises(ValueError):
                publisher.validate_local_bundle(exe, mf)

            manifest["application"]["dirty"] = False
            mf.write_text(json.dumps(manifest), encoding="utf-8")
            exe.write_bytes(payload + b"tampered")
            with self.assertRaises(ValueError):
                publisher.validate_local_bundle(exe, mf)

    def test_download_center_metadata_preserves_macos_and_relative_path(self):
        existing_latest = {
            "schemaVersion": 1,
            "version": "0.2.2612012",
            "downloads": {
                "macos": {
                    "version": "0.2.2610305",
                    "filename": "his-ai-assistant-macos-arm64-0.2.2610305-universal.dmg",
                    "path": "releases/0.2.2610305/his-ai-assistant-macos-arm64-0.2.2610305-universal.dmg",
                }
            },
        }
        existing_releases = {"latest": "0.2.2612012", "releases": [{"version": "0.2.2612012"}]}
        sha512 = base64.b64encode(hashlib.sha512(b"abc").digest()).decode("ascii")
        latest, releases, yml = publisher.build_download_center_metadata(
            existing_latest,
            existing_releases,
            version="0.2.2612013",
            exe_name="qc-client-setup-0.2.2612013-universal-allinone.exe",
            size=1024,
            sha256_hex="c" * 64,
            sha512_b64=sha512,
            now_iso="2026-12-01T09:10:00+00:00",
            notes="test",
        )
        self.assertEqual(latest["downloads"]["macos"]["version"], "0.2.2610305")
        self.assertFalse(latest["downloads"]["windows"]["path"].startswith("/"))
        self.assertEqual(releases["latest"], "0.2.2612013")
        self.assertEqual(releases["releases"][0]["version"], "0.2.2612013")
        self.assertIn(f"sha512: {sha512}\n", yml)

    def test_remote_publisher_script_has_zero_hardcoded_secrets(self):
        script = publisher.build_remote_platform_publisher_script(
            "0.2.2612013",
            "qc-client-setup-0.2.2612013-universal-allinone.exe",
            "/tmp/qc-client-022612013",
        )
        self.assertIn("/qc-secrets/PLATFORM_ADMIN_KEY", script)
        self.assertNotIn("X-Platform-Admin-Key: ", script)
        self.assertNotIn("curl -H", script)


if __name__ == "__main__":
    unittest.main()
