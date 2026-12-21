<!-- SPDX-License-Identifier: Apache-2.0 -->

# Alignment with WRI's GNW Self-Hosted Monitoring scripts

Alignment last confirmed by code reading on 2026-12-07 against commit
`1bcad27fc1983f5dac19eb9705dddd641e737d19` of <https://github.com/wri/gnw-self-hosted-monitoring>;
known departures: see the list below. The record of this check is `app/core/wri_alignment.py`.

How it was checked: each step of `post2020.py`, `ghg.py` and `hash_zarr.py` was read and matched by hand
to the LUC Analytics code that adapts it. No script was run side by side with LUC Analytics on real data,
so this is a code reading, not an output comparison. WRI has not reviewed or approved this check.

Upstream line numbers below refer to that commit. At that commit the three scripts are byte-identical to
commit `190b4633`, the source of the copy in `third_party/gnw-self-hosted-monitoring/`.

## Steps that match

For every step not listed below, the code reading found no difference that changes a user's analysis
result, including the constants 20, 4019, 3,
1 to 7, 10000, rounding to 4 decimals, 0.0975, 0.005, 19, 1000, the day origin 2014-12-31, SHA-256 and
the list of metadata file names.

## Known departures

- **D2. Alerts window.** `post2020.py` (lines 230-232) uses a fixed lower bound, day 4019 (2026-01-01), and no
  upper bound. LUC Analytics uses a start of 2026-01-01 at the earliest: the default start, which follows
  the tree cover loss data, is clamped up to that floor, and a custom start earlier than it is refused. By
  default, the window has an open end at the alerts data coverage date (the declared manifest or store
  maximum, else the publisher's content date, else the run date; `app/config_analysis.py`,
  `app/core/datasets.py`). The window remains user-selectable, and a custom end is capped at that same
  coverage date. The start follows the tree cover loss data rather than a fixed day: it moves only later,
  with the tree cover loss data, never earlier. This is a decision of the LUC Analytics owner (2026-12-07).
  Can change results: yes, when a user picks custom dates, and when the tree cover loss data moves to a
  later year, which moves the start. With default settings today, the start equals the script's day 4019
  (2026-01-01, `tests/core/test_engine_window.py` pins this date); the end differs, as above.
- **D4. Points and lines.** The script stops on a point and on a straight horizontal or vertical line, but
  gives a number for a diagonal line (the pixels it crosses). LUC Analytics writes error 1002 for a point
  without a size or error 1004 for a line and gives no number for any of them. Can change results: yes, for a
  diagonal line: the script gives a number, LUC Analytics gives none.
- **D5. Closed: where the filtered tree cover loss layer has no data over a location, LUC Analytics gives no
  emissions factor for it: it writes error 2003 and continues, as the script stops there (ghg.py lines 283-284).
  A pixel inside the layer that is 0 is valid data (no loss), so the location stays ok with factor 0. Can change
  results: no; no number is produced for that location.**
- **D6. Closed: emissions are weighted per pixel and then summed, as the script (ghg.py lines 303-307);
  LUCA's sum is exactly rounded. An exact last-digit match with ghg.py cannot be guaranteed, because the script's
  own sum order is not fixed (it depends on its library versions and data chunks); the side-by-side run is the
  evidence. Lists analyzed before this release show factors in the earlier order until they are run again.**
- **D7. Yield with more than 4 decimals.** LUC Analytics refuses a yield with more than 4 decimals. Can
  change results: no; such a yield cannot be entered.
- **D8. Closed:** factor years 2020 to 2025, as the script (`ghg.py` lines 355-356). LUC Analytics counts
  the six years back from the latest data year.
- **D10. Invalid polygon shapes.** The script analyzes a self-crossing outline as drawn, a multi-part
  shape whose parts share an edge or overlap as drawn, and a shape whose holes cross the outline or each
  other, lie outside it or cut it apart as drawn. LUC Analytics writes errors 1005-1007 for a polygon whose
  outline crosses or touches itself, or has a zero-width spike, error 1008 or 1009 for a multi-part shape
  whose parts share an edge or overlap, and error 1010, 1011 or 1012 for a shape whose holes cross the
  outline or each other, lie outside it or cut it apart, instead. Can change results: only for those rows;
  no number is produced for them.
- **Indigenous lands column.** The script adds `indig_area` for users who can read WRI's private data; LUC
  Analytics does not provide it (decision of the LUC Analytics owner, 2026-12-07). Can change results: no.
  Only the column is absent; the script computes every other column without it.

LUC Analytics also adds outputs the scripts do not have: per-year loss, per-day alert counts, an area check
that never changes a value, a tiled mode, and a total emissions factor column. None of them changes the
upstream columns.

## Tests that pin parity

- `tests/core/test_zarr_fingerprint.py` runs WRI's own `hash_zarr.py` and the app's fingerprint on one
  synthetic store and requires equal results.
- `tests/core/test_ef_factors.py` checks the emissions weights and rounding against hand-computed values; it
  does not run `ghg.py`.
- `tests/core/test_engine_window.py` checks the default alert day bounds and the confidence threshold.
- No test runs `post2020.py` or `ghg.py` side by side with LUC Analytics on any data.

## Not established

- The data type of WRI's published area layers.
- A side-by-side run of `post2020.py` or `ghg.py` and LUC Analytics on real data. Faithfulness here rests
  on code reading, not on output comparison.
- Whether WRI's tree cover loss store declares its latest year (this drives the D2 start), and what the
  publisher's date returns today (this drives the D2 default end).
