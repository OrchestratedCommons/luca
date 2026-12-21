// SPDX-License-Identifier: Apache-2.0
//
// The bottom-left floating stack, as data.
// MapView measures these members bottom-up and publishes each lane token from their VISIBLE heights,
// one --luc-bl-stack-gap apart (MapView.css). The array order IS the stack order, lowest first.
//
// Why this lives outside MapView.tsx: a scoped source-text test takes the FIRST `map-grid-not-computed` in
// MapView.tsx and expects the overlay's JSX there. A selector list written above that JSX would move the first
// occurrence and fail the test for an unrelated reason.
// The list is checked against the CSS (blStack.test.ts): every rule whose `bottom` reads a stack
// lane token must name a member here, and every member here must be such a consumer. A new toast
// class added to the stylesheet but not to this list would float at a stale offset; the check turns
// that into a failing test.

export interface BlStackLane {
  /** The lane token MapView publishes inline on .map-content. */
  token: string;
  /** Every element that sits in this lane (a comma-separated selector list). */
  selectors: string;
  /** Extra px an element sits above its lane's bottom — declared in CSS as calc(token + Npx). */
  extraAbovePx?: (el: Element) => number;
}

/** The BL panels: while one is open, the stack starts one gap above it instead of above the chip block.
 *  The sheet host joins the live-zoom panel in the ONE bottom-left panel slot (one open at a time). */
export const BL_STACK_PANEL_SELECTOR = '.map-live-zoom-panel, .sheet-host';

/** Where the sheet host's bottom sits: one gap above the chip block, published by the stack effect. */
export const BL_SHEET_BOTTOM_TOKEN = '--luc-bl-sheet-bottom';

/** The quadrant anchor. A chip's panel opens in the chip's OWN quadrant, so its TOP edge
 *  (tl/tr) or BOTTOM edge (br) is measured from the chip zone it belongs to, one gap clear of it — the same
 *  measured-anchor idiom BL_SHEET_BOTTOM_TOKEN uses. The stack effect publishes each token; MapView.css reads the
 *  one the panel's `data-quadrant` names. A zone that is not laid out publishes nothing, and the CSS corner fallback stands. */
export interface SheetQuadrantAnchor {
  /** The quadrant whose panel reads this token. */
  quadrant: 'tl' | 'tr' | 'br';
  /** The token the stack effect publishes, in the panel's containing-block coordinates. */
  token: string;
  /** The chip zone the anchor is measured from. */
  selector: string;
  /** Which panel edge the token places. */
  edge: 'top' | 'bottom';
}

export const SHEET_QUADRANT_ANCHORS: ReadonlyArray<SheetQuadrantAnchor> = [
  { quadrant: 'tl', token: '--luc-sheet-tl-top', selector: '.map-chip-zone--tl', edge: 'top' },
  { quadrant: 'tr', token: '--luc-sheet-tr-top', selector: '.map-chip-zone--tr', edge: 'top' },
  { quadrant: 'br', token: '--luc-sheet-br-bottom', selector: '.map-chip-zone--br', edge: 'bottom' },
];

/** The BOTTOM-LEFT panel slot — the live-zoom panel and a sheet host anchored BL. The sheet host opens in its chip's
 *  quadrant, so only a `bl` sheet is a member of the BL disclosure stack; a tl/tr/br sheet must
 *  NOT lift those lanes. RAIL_YIELD_SELECTOR keeps the broader BL_STACK_PANEL_SELECTOR — the rail yields to ANY panel. */
export const BL_PANEL_SELECTOR = '.map-live-zoom-panel, .sheet-host[data-quadrant="bl"]';

/** What an open sheet and the lanes above it must end below: the TOP chip zones. A zoom-rail ceiling
 *  would halve every sheet at the right edge, mid-band. */
export const BL_SHEET_CEILING_SELECTOR = '.map-chip-zone--tl, .map-chip-zone--tr';

/** The zoom rail, placed by the stack effect: centred in the free band, hidden while an open panel overlaps it. */
export const RAIL_SELECTOR = '.map-rail';
/** The rail's measured top, relative to its containing block; published by the stack effect. */
export const RAIL_TOP_TOKEN = '--luc-rail-top';
/** How long (ms) the rail is left where it is after a rail click, and how long after a mount or resize it keeps re-centring;
 *  declared once in MapView.css on the token host. */
export const RAIL_SETTLE_TOKEN = '--luc-rail-settle-ms';

/** The sheet host's MEASURED height cap, so sheet + stacked lanes end one gap below the ceiling. */
export const BL_SHEET_MAX_TOKEN = '--luc-bl-sheet-max';

/** Where the PERSISTENT stack ends, measured by the stack effect (chips plus disclosure lines, not transient
 *  sheets/panels). The A/B swipe grip rides one gap above it; an open sheet or live-zoom panel covers it. */
export const BL_STACK_TOP_TOKEN = '--luc-bl-stack-top';

// Nothing from the old ladder sits above these lanes. The live-zoom indicator is a CHIP INSIDE the
// block (the anchor), not a lane: its absolute `.map-zoom-indicator` placement and the
// `--luc-zone-bl-zoom-indicator` lane it read no longer exist. blStack.test.ts holds every `bottom:` consumer of a
// stack lane token to this list, so an element that stacked above the lanes would have to be named here.

/** Elements whose RESIZE moves the chip block without resizing anything in the stack.
 *  The attribution bar wraps, --luc-attribution-height changes, and the block moves: a move is not a
 *  resize, but the bar's own resize is, so the bar is watched. */
export const BL_STACK_MOVERS = '.leaflet-control-attribution';

/** The element the chip block's lane and sheet tokens publish onto, where MapView.css declares their fallbacks:
 *  the Location and list dialogs' .map-content, and the drawer map's .map-token-host (the drawer has no modal box). */
export const MAP_TOKEN_HOST_SELECTOR = '.map-token-host, .map-content';

export const BL_STACK_LANES: ReadonlyArray<BlStackLane> = [
  { token: '--luc-zone-bl-downsampled', selectors: '.map-composite-downsampled, .map-composite-downsampled-restore' },
  {
    token: '--luc-zone-bl-toast',
    selectors:
      '.map-grid-status, .map-grid-error, .map-grid-not-computed, .map-grid-computing, .map-grid-compute-gave-up, .map-grid-refused',
    // .map-grid-refused is declared at calc(toast + 24px) in MapLayers.css; blStack.test.ts holds the two equal.
    extraAbovePx: (el) => (el.classList.contains('map-grid-refused') ? 24 : 0),
  },
  { token: '--luc-zone-bl-google-error', selectors: '.map-google-error' },
  { token: '--luc-zone-bl-tile-error', selectors: '.basemap-tile-error' },
  // The no-period imagery prompt (ImageryPeriodPrompt.tsx), a never-fold disclosure.
  { token: '--luc-zone-bl-imagery-prompt', selectors: '.map-imagery-prompt' },
];

/** What the zoom rail yields to. The rail must hide for the overview notice
 *  (`.map-composite-downsampled` — a stack LANE, not a panel) as well as the two PANELS, or a tap on the rail's buttons
 *  lands on the notice (seen on narrow viewports).
 *  It is exactly the set the effect already watches, deliberately: the rail must never yield to
 *  something whose appearance would not also trigger a re-measure, or it would hide once and stay hidden after the thing went away.
 *  Used ONLY by the rail's overlap loop — BL_STACK_PANEL_SELECTOR keeps its own meaning (where the STACK starts, and the sheet cap it
 *  feeds), because one selector answering two questions is what went wrong in the first version. */
export const RAIL_YIELD_SELECTOR = [...BL_STACK_LANES.map((l) => l.selectors), BL_STACK_PANEL_SELECTOR].join(', ');

/** The bare class names of every member, for class-attribute records whose element LOST membership. */
export const BL_STACK_MEMBER_CLASSES: ReadonlySet<string> = new Set(
  [...BL_STACK_LANES.map((l) => l.selectors), BL_STACK_PANEL_SELECTOR]
    .flatMap((s) => s.split(','))
    .map((s) => s.trim().replace(/^\./, '')),
);
