# SPDX-License-Identifier: Apache-2.0
import pytest
from app.results.drivers import dominant_driver

def test_dominant_driver_below_floor():
    """Test that values below the floor return 'None detected'."""
    result = dominant_driver({"perm_agric": 0.001, "hard_commod": 0.002}, floor_ha=0.01)
    assert result["dominant_driver"] == "None detected"
    assert result["is_none"] is True
    assert result["is_mixed"] is False
    assert result["dominant_share"] is None

def test_dominant_driver_dominant():
    """Test a dominant driver >50%."""
    result = dominant_driver({
        "perm_agric": 60, 
        "hard_commod": 20,
        "shift_cult": 10,
        "logging": 5,
        "wildfire": 3,
        "settle_infra": 1,
        "other_nat": 1
    })
    assert "Permanent agriculture" in result["dominant_driver"]
    assert "60%" in result["dominant_driver"]
    assert result["is_none"] is False
    assert result["is_mixed"] is False
    assert result["dominant_share"] > 0.5

def test_dominant_driver_mixed():
    """Test mixed drivers <=50%."""
    result = dominant_driver({
        "perm_agric": 40, 
        "hard_commod": 30,
        "shift_cult": 20,
        "logging": 5,
        "wildfire": 3,
        "settle_infra": 1,
        "other_nat": 1
    })
    assert "Mixed" in result["dominant_driver"]
    assert "Permanent agriculture" in result["dominant_driver"]
    assert "40%" in result["dominant_driver"]
    assert result["is_none"] is False
    assert result["is_mixed"] is True
    assert result["dominant_share"] <= 0.5

def test_dominant_driver_exact_tie():
    """An exact tie is reported as a mixed tie."""
    result = dominant_driver({
        "perm_agric": 50, 
        "hard_commod": 50,
        "shift_cult": 0,
        "logging": 0,
        "wildfire": 0,
        "settle_infra": 0,
        "other_nat": 0
    })
    assert result["is_tie"] is True
    assert result["dominant_driver"] == "Mixed (tie)"
    assert result["is_mixed"] is True
    assert result["dominant_share"] == 0.5

def test_dominant_driver_tie_vs_near_tie():
    """The epsilon boundary (1e-9) separates a tie from a near-tie."""
    res_tie = dominant_driver({"perm_agric": 50, "hard_commod": 50})
    assert res_tie["is_tie"] is True
    assert res_tie["dominant_driver"] == "Mixed (tie)"

    res_near = dominant_driver({"perm_agric": 50.0, "hard_commod": 49.99})
    assert res_near["is_tie"] is False
    assert res_near["dominant_driver"] != "Mixed (tie)"

def test_dominant_driver_mixed_threshold_config():
    """The mixed threshold is a parameter and changes the result."""
    # perm_agric has 45% share (total 100)
    areas = {"perm_agric": 45, "hard_commod": 35, "shift_cult": 20}
    
    # mixed_threshold=0.5 -> mixed
    res_mixed = dominant_driver(areas, mixed_threshold=0.5)
    assert res_mixed["is_mixed"] is True
    assert "Mixed · top:" in res_mixed["dominant_driver"]

    # mixed_threshold=0.4 -> dominant (share 0.45 > threshold 0.4)
    res_dominant = dominant_driver(areas, mixed_threshold=0.4)
    assert res_dominant["is_mixed"] is False
    assert "Permanent agriculture" in res_dominant["dominant_driver"]

def test_dominant_driver_none_floor_config():
    """The none-detected floor is a parameter and changes the result."""
    areas = {"perm_agric": 0.5}
    
    # floor_ha=1.0 -> None detected
    res_none = dominant_driver(areas, floor_ha=1.0)
    assert res_none["dominant_driver"] == "None detected"
    assert res_none["is_none"] is True

    # floor_ha=0.1 -> detected
    res_detected = dominant_driver(areas, floor_ha=0.1)
    assert res_detected["dominant_driver"] != "None detected"
    assert res_detected["is_none"] is False

def test_dominant_driver_dominant_string_regression():
    """The dominant string matches the expected literal format."""
    # perm_agric has 60% share (total 100)
    result = dominant_driver({"perm_agric": 60, "hard_commod": 40})
    assert result["dominant_driver"] == "Permanent agriculture · 60%"
    assert result["is_mixed"] is False

def test_dominant_driver_mixed_string_regression():
    """The mixed string matches the expected literal format."""
    # perm_agric has 40% share (total 100)
    result = dominant_driver({"perm_agric": 40, "hard_commod": 30, "shift_cult": 30})
    assert result["dominant_driver"] == "Mixed · top: Permanent agriculture 40%"
    assert result["is_mixed"] is True

def test_dominant_driver_separator_and_rounding():
    """The separator is the real middot and the percentage is rounded to an integer."""
    result = dominant_driver({"perm_agric": 60, "hard_commod": 40})
    assert "·" in result["dominant_driver"]
    # check that there's no decimal in the percentage (e.g. 60% not 60.0%)
    assert "60%" in result["dominant_driver"]
    assert "60.0%" not in result["dominant_driver"]

def test_dominant_driver_all_zero():
    """Test all zero drivers."""
    result = dominant_driver({
        "perm_agric": 0, 
        "hard_commod": 0,
        "shift_cult": 0,
        "logging": 0,
        "wildfire": 0,
        "settle_infra": 0,
        "other_nat": 0
    })
    assert result["dominant_driver"] == "None detected"
    assert result["is_none"] is True

def test_dominant_driver_single_driver():
    """Test single driver at 100%."""
    result = dominant_driver({
        "perm_agric": 100, 
        "hard_commod": 0,
        "shift_cult": 0,
        "logging": 0,
        "wildfire": 0,
        "settle_infra": 0,
        "other_nat": 0
    })
    assert "Permanent agriculture" in result["dominant_driver"]
    assert "100%" in result["dominant_driver"]
    assert result["is_none"] is False
    assert result["is_mixed"] is False

def test_dominant_driver_with_none_values():
    """Test handling of None/missing values."""
    result = dominant_driver({
        "perm_agric": 50, 
        "hard_commod": None,  # Should be treated as 0
        "shift_cult": 0,
    })
    assert "Permanent agriculture" in result["dominant_driver"]
    assert result["is_none"] is False


def test_dominant_driver_all_zero_with_zero_floor():
    """An all-zero vector does not divide by zero or crash when floor_ha is 0.0."""
    result = dominant_driver({
        "perm_agric": 0, 
        "hard_commod": 0,
        "shift_cult": 0,
        "logging": 0,
        "wildfire": 0,
        "settle_infra": 0,
        "other_nat": 0
    }, floor_ha=0.0)
    assert result["dominant_driver"] == "None detected"
    assert result["is_none"] is True
    assert result["is_tie"] is False
    assert result["dominant_share"] is None