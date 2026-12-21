# SPDX-License-Identifier: Apache-2.0
import pytest
import subprocess
import tempfile
import os
from pathlib import Path

def test_neutral_language_scan():
    """Test that the neutral language scan finds no banned terms."""
    # Grep the app directory only, to avoid matching test files
    cmd = ["grep", "-rInE", "open.?source|freely available|\\bFCD\\b|\\bGHG\\b|negligible risk|\\bindigenous\\b|protected areas?", "app"]
    
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, cwd=Path(__file__).parent.parent.parent)
        # Should find no matches in app directory
        # Note: grep returns 1 when no matches found, 0 when matches found
        assert result.returncode == 1, f"Found banned terms in app directory: {result.stdout}"
    except FileNotFoundError:
        pytest.skip("grep command not available")

def test_neutral_language_negative_control():
    """Negative control: prove the grep actually fires by seeding a banned term."""
    with tempfile.TemporaryDirectory() as tmpdir:
        # Create a temporary file with a banned term
        test_file = Path(tmpdir) / "test_file.py"
        test_file.write_text("# This file contains open-source software\n")
        
        # Run the grep command on this directory
        cmd = ["grep", "-rInE", "open.?source|freely available|\\bFCD\\b|\\bGHG\\b|negligible risk|\\bindigenous\\b|protected areas?", str(tmpdir)]
        
        try:
            result = subprocess.run(cmd, capture_output=True, text=True)
            # Should find the banned term
            assert result.returncode == 0  # grep returns 0 when matches found
            assert "open-source" in result.stdout
        except FileNotFoundError:
            pytest.skip("grep command not available")
