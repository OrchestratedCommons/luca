// SPDX-License-Identifier: Apache-2.0
//
// The one fixture-list selector for the served-build e2e suites.
//
// A suite needs a list that has a PROPERTY (COMPLETE, enough locations, carries the locations the suite visits), not a
// list with a particular human-editable NAME. The served DB can hold several lists with the same name and a list may
// be renamed between deploys, so selecting by name is ambiguous and a default name goes stale. Every suite that needs
// a list obtains it from `selectFixtureList` here, so two suites can never disagree about the fixture.
//
// Property (all optional, combined):
//   minLocationCount       the list's location_count must be >= this
//   requireStoredLocations the list must have stored location rows (a rerun needs them; the API refuses otherwise)
//   requiredLocationNames  every one of these location names must be among the list's stored rows
// Tie-break: deterministic and total — location_count DESC then list_id ASC ("largest-first", the default), or
// location_count ASC then list_id ASC ("smallest-first"). Two runs over the same DB therefore choose the same list.
//
// Override: `E2E_LIST_ID` names a list by ID (never by name). It is an explicit choice and skips the property check;
// a missing id is still SETUP FAILED, never a silent fallback to another list.
//
// When no list qualifies the selector throws `SetupFailed`, whose message NAMES THE PROPERTY. The suite prints it as
// `SETUP FAILED: …` and exits 2 (INCONCLUSIVE — no verdict, never a pass), which run.sh reports by name.

/** The two location names the list-based suites visit: '161' (four suites) and '243' (results-pagination). They are
 *  required TOGETHER by all five, so the five provably choose the same list. */
export const FIXTURE_REQUIRED_LOCATIONS = ['161', '243'];

/** Raised by `selectFixtureList` when no list satisfies the property; the message names the property. */
export class SetupFailed extends Error {
  constructor(message) {
    super(message);
    this.name = 'SetupFailed';
  }
}

/** The property, in words, as it appears in a `SETUP FAILED:` line. */
export function describeProperty({
  minLocationCount = 0,
  requiredLocationNames = [],
  requireStoredLocations = false,
  order = 'largest-first',
} = {}) {
  const parts = ['COMPLETE list'];
  if (minLocationCount > 0) parts.push(`with location_count >= ${minLocationCount}`);
  if (requireStoredLocations) parts.push('with stored locations');
  if (requiredLocationNames.length) parts.push(`containing locations ${requiredLocationNames.join(',')}`);
  parts.push(order === 'smallest-first' ? '(smallest first)' : '(largest first)');
  return parts.join(' ');
}

async function getJson(base, path) {
  const r = await fetch(`${base}${path}`);
  if (r.status !== 200) throw new Error(`GET ${path} -> ${r.status}`);
  return r.json();
}

/** The stored location names of a list, from the results API (the same rows the table renders). */
async function storedLocationNames(base, listId) {
  const body = await getJson(base, `/api/lists/${listId}/results/post2020`);
  const rows = body.rows || [];
  return new Set(rows.map((r) => String(r.name ?? r.location_name ?? '')));
}

/**
 * Choose the fixture list by property. Returns the list's /api/lists meta object.
 * Throws `SetupFailed` (message names the property) when nothing qualifies or the API is unreachable.
 */
export async function selectFixtureList(base, {
  minLocationCount = 0,
  requiredLocationNames = [],
  requireStoredLocations = false,
  order = 'largest-first',
} = {}) {
  const property = describeProperty({ minLocationCount, requiredLocationNames, requireStoredLocations, order });
  let lists;
  try {
    const body = await getJson(base, '/api/lists');
    lists = Array.isArray(body) ? body : body.lists || [];
  } catch (err) {
    throw new SetupFailed(err.message);
  }

  const override = (process.env.E2E_LIST_ID || '').trim();
  if (override) {
    const list = lists.find((l) => l.list_id === override);
    if (!list) throw new SetupFailed(`E2E_LIST_ID=${override} matches no list (property "${property}")`);
    return list;
  }

  const candidates = lists.filter((l) => l.status === 'COMPLETE' && Number(l.location_count) >= minLocationCount);
  const qualified = [];
  for (const list of candidates) {
    if (!requiredLocationNames.length && !requireStoredLocations) {
      qualified.push(list);
      continue;
    }
    let names;
    try {
      names = await storedLocationNames(base, list.list_id);
    } catch {
      // could-not-look: a list whose stored rows cannot be read does not qualify (never counted as a match)
      continue;
    }
    if (requireStoredLocations && names.size === 0) continue;
    if (!requiredLocationNames.every((n) => names.has(n))) continue;
    qualified.push(list);
  }

  if (!qualified.length) {
    const largest = lists.reduce((m, l) => Math.max(m, Number(l.location_count) || 0), 0);
    throw new SetupFailed(
      `no list qualifies for the property "${property}" (largest list has ${largest} locations, ${lists.length} lists served)`,
    );
  }

  qualified.sort((a, b) => {
    const byCount = Number(a.location_count) - Number(b.location_count);
    if (byCount !== 0) return order === 'smallest-first' ? byCount : -byCount;
    return a.list_id < b.list_id ? -1 : a.list_id > b.list_id ? 1 : 0;
  });
  return qualified[0];
}

/**
 * Open a list's results page by list IDENTITY: the row's own link (`a.list-link[href="/lists/<id>"]`), never a link
 * located by its text. A hard load of a deep route lands on "/" (the app redirects), so the navigation
 * starts at the Lists page and clicks the row link, exactly as a user does.
 */
export async function gotoListById(page, base, listId) {
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  const link = page.locator(`a.list-link[href="/lists/${listId}"]`).first();
  await link.waitFor({ timeout: 30000 });
  await link.click();
  await page.waitForURL(/\/lists\//, { timeout: 30000 });
}
