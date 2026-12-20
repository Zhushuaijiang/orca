from __future__ import annotations

import os
from pathlib import Path

import pytest
from playwright.sync_api import Page, sync_playwright


WORK_ITEM_ID = os.getenv("TEST_WORK_ITEM_ID", "DFHIS-00000")
ARTIFACT_ROOT = Path(os.getenv("TEST_ARTIFACT_ROOT") or (Path.cwd() / "ui-test-artifacts"))
EVIDENCE_DIR = ARTIFACT_ROOT / WORK_ITEM_ID / "evidence"
SCREENSHOT_DIR = EVIDENCE_DIR / "screenshots"
VIDEO_DIR = EVIDENCE_DIR / "videos"

BASE_URL = os.getenv("DFHIS_BASE_URL", "http://127.0.0.1/")
USERNAME = os.getenv("DFHIS_USERNAME", "")
PASSWORD = os.getenv("DFHIS_PASSWORD", "")
HEADLESS = os.getenv("UI_HEADLESS", "true").lower() not in {"0", "false", "no"}


def login_and_open_target(page: Page) -> None:
    """Replace with requirement-specific login, system selection, and navigation."""
    page.goto(BASE_URL, wait_until="domcontentloaded", timeout=60_000)
    raise NotImplementedError("Implement stable DFHIS navigation before execution")


@pytest.mark.his_ui
def test_requirement_scenario() -> None:
    SCREENSHOT_DIR.mkdir(parents=True, exist_ok=True)
    VIDEO_DIR.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=HEADLESS)
        context = browser.new_context(
            viewport={"width": 1600, "height": 900},
            record_video_dir=str(VIDEO_DIR),
            record_video_size={"width": 1600, "height": 900},
        )
        page = context.new_page()
        try:
            login_and_open_target(page)
            # Perform only the safe requirement-specific action here.
            # Assert both the expected UI result and absence of forbidden downstream UI.
            page.screenshot(path=str(SCREENSHOT_DIR / "scenario_passed.png"))
        except Exception:
            page.screenshot(path=str(SCREENSHOT_DIR / "scenario_failed.png"))
            raise
        finally:
            context.close()
            browser.close()

