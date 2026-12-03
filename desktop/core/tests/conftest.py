"""
Shared pytest fixtures - kept deliberately minimal. Every test file up
to Stage 9 got by without a conftest.py at all, and test_polish.py's own
`recovery_dirs` fixture is opt-in on purpose (only tests that actually
exercise core.recovery need it, and each gets its own tmp_path-scoped
directory).

Added in Stage 10, and autouse for a different reason: engine.runtime_dirs
holds one module-level data_dir that several RPC methods need set before
they'll run at all - font.getPreview, measurement.compute, the scan job,
and timemachine/repair/organizer's transaction managers (see
runtime_dirs.py's own docstring for the regression that module fixes).
Real usage gets this from main.py once at startup; tests never go
through main.py, so without this fixture, every test touching one of
those code paths would need to remember to set it up itself - exactly
the kind of easy-to-forget setup that caused the regression in the
first place. autouse=True means no test has to know this dependency
exists, matching how main.py callers never have to think about it
either.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.engine import runtime_dirs


@pytest.fixture(autouse=True)
def _runtime_dirs_per_test(tmp_path):
    runtime_dirs.set_data_dir(tmp_path / "runtime")
