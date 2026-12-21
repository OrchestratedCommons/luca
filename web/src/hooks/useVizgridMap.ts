// SPDX-License-Identifier: Apache-2.0
//
// The single client path for the global grid: ensure, poll, cells and session memory.
//
// Both surfaces that draw the grid (the Location map and the drawer map) call this one hook.
// It owns these decisions:
//   - The caller's `enabled` input is the only switch for the grid store map path.
//   - The drawn tier is `vizgridFactorForZoom` (null means "zoom in"), read with the last drawn
//     factor as `current` so the hysteresis hold is the band rule's own.
//   - The request bbox is the visible map's cells plus one rim, sent as w,s,e,n.
//   - No selection params are sent until a user or template choice made one.
//   - One ensure runs per (List, Location, factor) per open map; a second caller joins it.
//   - A `substituted` answer ensures and polls its served factor through that same path, so the
//     coarser cells it drew are calculated rather than left pending.
//   - Polling sends `job=` every 3000 ms, at most 20 re-reads, then gives up; it stops on
//     ready/failed/expired, and `ready` + `stored` drops `job` for later requests.
//   - A refused ensure shows the failed state, but the store's cells are still read.
//   - Session-only words are kept in an in-memory Map for the tab's life.
//   - The veil is shown only while no cells response of the open Location is drawn.
//
// No metrics or exports before the analysis has finished: nothing here turns an unknown cell
// into a neutral or an absent one. `decodeChunk` is the one decoder; this hook never re-derives
// a layer state.


import { useEffect, useMemo, useRef, useState } from 'react';
import { getVizCells, postVizEnsure } from '../api/endpoints';
import { useMeta, useRenderBands } from '../lib/meta';
import { getEfLookback } from '../lib/lossConfig';
import type { DecodedChunk, VizCellsResponse } from '../lib/vizgridWire';
import {
  cellWindowWithRim,
  footprintB,
  nativeFactorOf,
  VIZGRID_DRAW_FLOOR_CSS_PX,
  vizgridCellCssPx,
  vizgridFactorForZoom,
  windowLatLngBounds,
  type NativeWindow,
} from '../lib/renderBands';
import { resolutionClaim, SUB_PIXEL_PITCH_DEVICE_PX } from '../lib/subPixelPresence';
import type { CellDetailMode } from '../lib/cellDetailMode';
import {
  decodeLayers,
  ensureOnce,
  isAbort,
  isServerRefusal,
  KEY_SEP,
  mergeReadinessAnswers,
  NO_FACTORS,
  OFF_STATE,
  readinessBlocks,
  readinessFactor,
  readinessZoom,
  rememberLayers,
  sleep,
  VIZGRID_POLL_CAP,
  VIZGRID_POLL_MS,
  type JobHandle,
  type VizgridMapInput,
  type VizgridMapState,
  type VizgridReadiness,
} from './vizgridMapSupport';

export {
  VIZGRID_POLL_CAP,
  VIZGRID_POLL_MS,
  VIZGRID_READINESS_BLOCK_CHUNKS,
  readinessFactor,
  readinessZoom,
} from './vizgridMapSupport';
export type {
  VizgridMapInput,
  VizgridMapState,
  VizgridReadiness,
  VizgridStatus,
} from './vizgridMapSupport';

export function useVizgridMap(input: VizgridMapInput): VizgridMapState {
  const meta = useMeta();
  const renderBands = useRenderBands();
  const on = input.enabled;
  const factors = useMemo(
    () => meta?.viz?.tier_factors ?? NO_FACTORS,
    [meta],
  );
  const switchCssPx = renderBands.bands[0]?.cell_px;
  const hysteresisZoom = renderBands.hysteresisZoom;
  // The caller's mode; absent means auto, the plain zoom-driven tier rule.
  const cellDetailMode: CellDetailMode = input.cellDetailMode ?? 'auto';
  // The display's pixel ratio is an input like the mode. A non-finite or non-positive value is
  // not a ratio: it falls back to 1 rather than poisoning the request.
  const devicePixelRatio =
    typeof input.devicePixelRatio === 'number' && Number.isFinite(input.devicePixelRatio) && input.devicePixelRatio > 0
      ? input.devicePixelRatio
      : 1;
  // Native is the finest factor of the served ladder (declared once in `nativeFactorOf`).
  const nativeFactor = useMemo(() => nativeFactorOf(factors), [factors]);
  /**
   * One device pixel expressed in CSS px: the floor for the native-drawable question.
   *
   * `renderBands` is CSS-only, so the pixel ratio stays here: the one declared device-pixel
   * threshold is converted to a CSS-px floor once, and the same value answers whether native's own
   * cell clears one device pixel. It is not the forced factor's floor: when native is not
   * drawable, the view takes auto's tier answer, which reads the switch and the hysteresis.
   */
  const oneScreenPixelCssPx = SUB_PIXEL_PITCH_DEVICE_PX / devicePixelRatio;

  const [state, setState] = useState<VizgridMapState>(OFF_STATE);
  // The async loop reads the committed state synchronously (it is not a render function).
  const stateRef = useRef<VizgridMapState>(OFF_STATE);
  const sessionRef = useRef<Map<string, DecodedChunk>>(new Map());
  const lastFactorRef = useRef<number | null>(null);
  const jobRef = useRef<JobHandle | null>(null);
  // The job of the factor a `substituted` answer was served at, when that differs from the requested
  // one. The server answers a too-large request with a coarser tier's cells; that tier is only
  // calculated if it is ensured too, so its job is held beside the requested one (one ensure per key).
  const servedJobRef = useRef<JobHandle | null>(null);
  // The last `reloadKey` this hook acted on, so the drop happens once per clear (the drawn effect
  // also re-runs on a view, zoom or selection change).
  const reloadKeyRef = useRef<number | undefined>(input.reloadKey);
  // The readiness job is keyed like the drawn one, so the two loops join each other when the
  // drawn factor equals the readiness factor.
  const readinessJobRef = useRef<JobHandle | null>(null);
  // The last `reloadKey` the readiness loop acted on. It is separate from `reloadKeyRef` because
  // the two effects run in their own order; a clear must reset the readiness job too, or the
  // pre-clear `answered` outcome (and its decoded chunks) would keep export readiness READY for
  // cells the clear just removed.
  const readinessReloadKeyRef = useRef<number | undefined>(input.reloadKey);

  const { listId, locationId, locationBounds, zoom, view, selection } = input;

  const viewKey = view ? view.join(',') : '';
  const boundsKey = locationBounds ? locationBounds.join(',') : '';
  const selectionKey = selection
    ? [
        (selection.tcl_years ?? []).join(','),
        selection.alert_start ?? '',
        selection.alert_end ?? '',
      ].join('|')
    : '';
  // The EF tab's look-back layer: ensure sends `ef_lookback=1` and cells sends `ef_tcl_years` (an explicit list; an
  // empty selection is the full pool, from meta). Absent, neither is sent and every key below is the base key.
  const efOn = input.efLookback != null;
  const efYears = useMemo(
    () => (input.efLookback
      ? (input.efLookback.years.length ? [...input.efLookback.years] : [...(getEfLookback()?.years ?? [])])
      : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [efOn, (input.efLookback?.years ?? []).join(',')],
  );
  const efKey = efOn ? `ef:${efYears.join(',')}` : '';
  const factorsKey = factors.join(',');

  /**
   * The forced-state stamp, in one place: every commit (drawn loop and readiness loop) carries it,
   * so no commit leaves a stale claim beside fresh cells.
   *
   * The patch that carries `servedFactor` is the commit that sets the drawn response, and it
   * stamps its own zoom and mode (`servedZoom` / `servedMode`). Every other commit leaves the stamp
   * alone and re-reads the claim from it. That keeps the claim a fact about the cells actually
   * drawn: the readiness loop's render closure has a different `zoom` / `cellDetailMode` whenever
   * the map moved since the drawn response arrived, and reading those would restate the cause from
   * a zoom the drawn cells were never measured at.
   *
   * It reads `resolutionClaim`, so the chip, the PDF legend and the suites cannot answer "is this
   * view merged?" and "why?" differently.
   */
  const claimPatch = (
    base: VizgridMapState,
    patch: Partial<VizgridMapState>,
  ): Partial<VizgridMapState> => {
    const setsDrawnResponse = Object.prototype.hasOwnProperty.call(patch, 'servedFactor');
    const servedZoom = setsDrawnResponse ? zoom : base.servedZoom;
    const claim = resolutionClaim({
      mode: setsDrawnResponse ? cellDetailMode : base.servedMode,
      servedRatio: setsDrawnResponse ? patch.servedFactor ?? null : base.servedFactor,
      nativeRatio: nativeFactor,
      nativeCellCssPx:
        nativeFactor == null || servedZoom == null || !Number.isFinite(servedZoom)
          ? null
          : vizgridCellCssPx(nativeFactor, servedZoom),
      devicePixelRatio,
    });
    return {
      nativeFactor,
      merged: claim.merged,
      forcedReason: claim.reason,
      ...(setsDrawnResponse ? { servedZoom: zoom, servedMode: cellDetailMode } : {}),
    };
  };

  useEffect(() => {
    let cancelled = false;
    const commit = (patch: Partial<VizgridMapState>) => {
      if (cancelled) return;
      const next = { ...stateRef.current, ...patch, ...claimPatch(stateRef.current, patch) };
      stateRef.current = next;
      setState(next);
    };

    // A change of `reloadKey` (the one signal a clear raises) drops every session raster kept for
    // THIS List. Session keys are `(List, layer, edition, factor, chunk, selection)`, so the List
    // prefix selects exactly this surface's kept words, and a chunk served before the clear can no
    // longer be overlaid onto the store's answer. The job handle is kept: the re-read asks the
    // store (which shows gray/absent where cells were removed) instead of forcing a recalculation.
    if (input.reloadKey !== reloadKeyRef.current) {
      reloadKeyRef.current = input.reloadKey;
      const prefix = `${listId}${KEY_SEP}`;
      for (const key of Array.from(sessionRef.current.keys())) {
        if (key.startsWith(prefix)) sessionRef.current.delete(key);
      }
    }

    if (!on) {
      jobRef.current = null;
      servedJobRef.current = null;
      lastFactorRef.current = null;
      const reset = { ...OFF_STATE, nativeFactor, readiness: stateRef.current.readiness };
      stateRef.current = reset;
      setState(reset);
      return;
    }
    const bounds = locationBounds;
    const veilWin = bounds ? footprintB(bounds[0], bounds[1], bounds[2], bounds[3]) : null;

    if (locationId == null || bounds == null || zoom == null || view == null) {
      // The view is not known yet: nothing can be requested, and the veil is the honest
      // "no response yet" picture rather than an empty map.
      commit({
        status: 'loading',
        requestedFactor: null,
        servedFactor: null,
        response: null,
        chunks: {},
        veil: veilWin,
        sessionOnly: false,
        error: false,
        refreshing: false,
        responseLocationId: null,
      });
      return;
    }

    const autoFactor = vizgridFactorForZoom({
      zoom,
      factors,
      current: lastFactorRef.current,
      hysteresisZoom,
      switchCssPx,
    });

    // One auto size. Native is drawn exactly where its own cell clears one device pixel; everywhere
    // else the user's max draws what auto would draw at this settled zoom with the same history
    // (`autoFactor`). There is no second size function: `autoFactor` is the one tier rule (switch
    // plus hysteresis), and the native question is `nativeFactorOf` x `vizgridCellCssPx` against
    // `oneScreenPixelCssPx`. When `autoFactor` is null and native is not drawable, the zoom-in state
    // shows and no cells are asked for.
    //
    // The 2 CSS px draw floor is not read here: it belongs to the auto zoom-in floor, the coarse
    // glyph minimum, the readiness zoom and the server's no-ratio admission. The forced view asks one
    // candidate, as auto does, so a 400 there shows the same failed state auto shows.
    const nativeDrawable =
      nativeFactor != null && vizgridCellCssPx(nativeFactor, zoom) >= oneScreenPixelCssPx;
    // Max at native covers the whole cycle, ladder retries included. The flag is fixed here, not
    // recomputed per candidate, so the history write below can tell a native-max request (native,
    // then its coarser retries) from one that asked auto's own answer (auto, or the forced view).
    const maxAtNative = cellDetailMode === 'max' && nativeDrawable;
    const requestedFactor = maxAtNative ? nativeFactor : autoFactor;

    if (requestedFactor === null) {
      // No ensure, no cells request, no cells. Max reaches this only when native is not drawable
      // and auto's own answer is null too: the same "zoom in" state auto reaches.
      commit({
        status: 'zoom_floor',
        requestedFactor: null,
        servedFactor: null,
        response: null,
        chunks: {},
        veil: null,
        sessionOnly: false,
        error: false,
        refreshing: false,
        responseLocationId: null,
      });
      return;
    }

    const sortedFactors = [...factors].sort((x, y) => x - y);
    // The ladder's ceiling is auto's history-held answer, never a stateless re-derivation: a native
    // 400 retries coarser only as far as the factor auto would draw at this zoom, and that same
    // answer advances auto's history below, so max and auto cannot diverge after a native refusal.
    const ladderCeiling = autoFactor ?? requestedFactor;
    const ladderFloor = Math.min(requestedFactor, ladderCeiling);
    // Auto keeps exactly one candidate. The fallback ladder is a max behaviour; giving auto the
    // same ladder would change what a refusal does (a 400 would walk coarser instead of failing).
    const ladder = cellDetailMode === 'max'
      ? sortedFactors.filter((f) => f >= ladderFloor && f <= ladderCeiling)
      : [requestedFactor];
    if (ladder.length === 0) ladder.push(requestedFactor);

    const controller = new AbortController();

    // `readAt` handles one candidate factor. It returns 'settled' when the candidate produced a
    // terminal state (ready / zoom_floor / gave_up / failed), so the cycle is over, or 'refused'
    // when the server refused this factor with an HTTP 400 (bbox too large, or a factor the served
    // ladder does not hold). On 'refused' nothing is committed, so the caller may ask again at the
    // next coarser factor. Keeping refusals apart from the generic error path stops a network
    // failure being mistaken for a size refusal: it still commits the failed state on the first try.
    // Once a response of this Location has been drawn, its cells stay and the veil is gone.
    const readAt = async (
      requested: number,
      bbox: [number, number, number, number],
      zoomRounded: number,
    ): Promise<'settled' | 'refused'> => {
      const keyFor = (f: number) => `${listId}${KEY_SEP}${locationId}${KEY_SEP}${f}${efOn ? `${KEY_SEP}ef` : ''}`;
      const ensureKey = keyFor(requested);
      const sameLocation = stateRef.current.responseLocationId === locationId;
      commit({
        status: sameLocation ? 'computing' : 'loading',
        requestedFactor: requested,
        ...(sameLocation ? {} : { servedFactor: null, response: null, chunks: {}, responseLocationId: null }),
        veil: sameLocation ? null : veilWin,
        sessionOnly: sameLocation ? stateRef.current.sessionOnly : false,
        error: false,
        refreshing: sameLocation,
      });

      // A served-factor job a substitution ensured is joined too: auto's history holds the served
      // factor, so the next request may name it directly.
      let job: JobHandle | null =
        jobRef.current && jobRef.current.key === ensureKey
          ? jobRef.current
          : servedJobRef.current && servedJobRef.current.key === ensureKey
            ? servedJobRef.current
            : null;
      let ensureRefused = false;

      if (!job) {
        try {
          // The shared in-flight ensure is not cancellable by any one caller: the promise is keyed
          // by (List, Location, factor), and a caller that supersedes while it is in flight must
          // join it, not inherit another caller's aborted signal. Each caller ignores a stale
          // result through its own `cancelled` flag after the await.
          const answer = await ensureOnce(ensureKey, () => postVizEnsure(listId, locationId, requested, efOn ? { efLookback: true } : undefined));
          if (cancelled) return 'settled';
          job = { key: ensureKey, jobId: answer.job_id, state: answer.job_state, persist: null };
          jobRef.current = job;
        } catch (err) {
          if (cancelled || isAbort(err)) return 'settled';
          // A refused ensure shows the failed state, but the store's cells are still read without
          // `job`. That read decides the outcome: a served answer draws, and a 400 is the size
          // refusal the max ladder falls back from.
          ensureRefused = true;
          job = null;
          jobRef.current = null;
        }
      }

      let reReads = 0;
      let reEnsured = false;
      // The factor `job` belongs to: the requested one, or the served one once a `substituted`
      // answer switched the cycle to the tier whose cells are on screen (at most once per cycle).
      let jobFactor = requested;
      let servedSwitched = false;
      const holdJob = (handle: JobHandle | null) => {
        if (jobFactor === requested) jobRef.current = handle;
        else servedJobRef.current = handle;
      };

      for (;;) {
        if (cancelled) return 'settled';
        const hasDrawn = stateRef.current.responseLocationId === locationId;
        const sendJob = job != null && !(job.state === 'ready' && job.persist === 'stored');
        let response: VizCellsResponse;
        try {
          response = await getVizCells(
            listId,
            {
              factor: requested,
              zoom: zoomRounded,
              bbox,
              // The ratio goes on every cells request, so the server admits a candidate by the
              // one device pixel rather than the 2 CSS px floor.
              dpr: devicePixelRatio,
              ...(selection?.tcl_years?.length ? { tcl_years: [...selection.tcl_years] } : {}),
              ...(efOn ? { ef_tcl_years: efYears } : {}),
              ...(selection?.alert_start ? { alert_start: selection.alert_start } : {}),
              ...(selection?.alert_end ? { alert_end: selection.alert_end } : {}),
              ...(sendJob ? { job: job!.jobId } : {}),
            },
            { signal: controller.signal },
          );
        } catch (err) {
          if (cancelled || isAbort(err)) return 'settled';
          // A 400 is the server refusing this request (`bbox_too_large` / `factor_not_enabled`), and
          // the ladder may answer it at a coarser factor. Nothing is committed: showing the failed
          // state for a refusal the map is about to work through would be wrong, and the veil/cells
          // of the drawn response must stay until a coarser answer replaces them.
          if (isServerRefusal(err)) return 'refused';
          // The drawn cells of the same Location stay; the veil is already null then.
          commit({ status: 'failed', error: true, refreshing: false, requestedFactor: requested });
          return 'settled';
        }
        if (cancelled) return 'settled';

        // A response with no persisted data draws the kept session-only words for the chunks it
        // answers for; a response with persisted data replaces them.
        const useSession = response.job_state === 'expired' || !sendJob;
        if (response.persist === 'session_only') {
          rememberLayers(listId, response, sessionRef.current);
        }
        const belowDrawFloor = response.state === 'below_draw_floor';
        const chunks = belowDrawFloor ? {} : decodeLayers(listId, response, sessionRef.current, useSession);
        if (job && response.job_state) job.state = response.job_state;
        if (job) job.persist = response.persist;
        // Auto's history stays auto's history, whatever the user's mode drew:
        // (a) a request that asked auto's answer (auto, or the forced max view) writes the served
        //     factor, so auto under a server substitution (the hysteresis hold of a substituted
        //     coarser answer) behaves as it always has;
        // (b) a max request at native, including its ladder retries, writes auto's answer at this
        //     zoom, never native and never the ladder's served factor. Otherwise after max at z14 a
        //     jump to z12.6 would ask 16 where auto holds 8, and switching modes at a forced zoom
        //     would change what is drawn;
        // (c) when auto's answer is null the history is left unchanged, as auto leaves it, so a
        //     native-max draw at such a zoom (possible at high pixel ratio near the floor) does not
        //     reset auto's hysteresis history.
        if (autoFactor !== null) {
          lastFactorRef.current = maxAtNative ? autoFactor : (response.served_factor ?? lastFactorRef.current);
        }

        const base: Partial<VizgridMapState> = {
          requestedFactor: requested,
          servedFactor: response.served_factor,
          response,
          chunks,
          veil: null,
          sessionOnly: response.persist === 'session_only',
          error: false,
          refreshing: false,
          responseLocationId: locationId,
        };

        if (belowDrawFloor) {
          // The answer carries no cells; the map says "zoom in" and does not poll.
          commit({ ...base, status: 'zoom_floor', servedFactor: null });
          return 'settled';
        }

        // A `substituted` answer carries the SERVED factor's cells, and only that tier's job
        // calculates them: polling the requested tier's job would leave them pending (gray) for good.
        // The served factor goes through the same ensure path (its held job is joined, never posted
        // twice), and the same cells request is re-read with that job through the poll below. The
        // request, the history write above and the substituted disclosure are unchanged.
        const servedFactor = response.served_factor;
        if (
          response.state === 'substituted' &&
          servedFactor != null &&
          servedFactor !== jobFactor &&
          !servedSwitched
        ) {
          servedSwitched = true;
          const servedKey = keyFor(servedFactor);
          let servedJob: JobHandle | null =
            servedJobRef.current && servedJobRef.current.key === servedKey ? servedJobRef.current : null;
          if (!servedJob) {
            try {
              const answer = await ensureOnce(servedKey, () => postVizEnsure(listId, locationId, servedFactor, efOn ? { efLookback: true } : undefined));
              if (cancelled) return 'settled';
              servedJob = { key: servedKey, jobId: answer.job_id, state: answer.job_state, persist: null };
            } catch (err) {
              if (cancelled || isAbort(err)) return 'settled';
              // The served tier cannot be calculated: the failed state shows, the cells as served stay.
              commit({ ...base, status: 'failed', error: true });
              return 'settled';
            }
          }
          jobFactor = servedFactor;
          job = servedJob;
          servedJobRef.current = servedJob;
          ensureRefused = false;
          commit({ ...base, status: 'computing', refreshing: hasDrawn });
          continue;
        }

        if (response.job_state === 'expired') {
          commit({ ...base, status: ensureRefused ? 'failed' : 'ready', error: ensureRefused });
          if (reEnsured) {
            // Re-ensure is capped at one per request cycle; a server that expires again ends the
            // cycle as gave_up instead of looping forever.
            commit({ status: 'gave_up', refreshing: false, requestedFactor: requested });
            return 'settled';
          }
          reEnsured = true;
          holdJob(null);
          const reFactor = jobFactor;
          const reKey = keyFor(reFactor);
          try {
            const answer = await ensureOnce(reKey, () => postVizEnsure(listId, locationId, reFactor, efOn ? { efLookback: true } : undefined));
            if (cancelled) return 'settled';
            job = { key: reKey, jobId: answer.job_id, state: answer.job_state, persist: null };
            holdJob(job);
          } catch (err) {
            if (cancelled || isAbort(err)) return 'settled';
            commit({ status: 'failed', error: true, refreshing: false, requestedFactor: requested });
            return 'settled';
          }
          if (cancelled) return 'settled';
          // No message of its own; the map shows the computing state again.
          commit({ status: 'computing', refreshing: hasDrawn, requestedFactor: requested });
          continue;
        }

        if (response.job_state === 'failed') {
          // The failed text shows; the cells as served stay drawn.
          commit({ ...base, status: 'failed', error: true });
          return 'settled';
        }

        if (response.job_state === 'computing') {
          commit({ ...base, status: 'computing', refreshing: hasDrawn });
          reReads += 1;
          if (reReads > VIZGRID_POLL_CAP) {
            // The poll gave up; the last cells stay drawn.
            commit({ status: 'gave_up', refreshing: false, requestedFactor: requested });
            return 'settled';
          }
          await sleep(VIZGRID_POLL_MS, controller.signal);
          continue;
        }

        commit({ ...base, status: ensureRefused ? 'failed' : 'ready', error: ensureRefused });
        return 'settled';
      }
    };

    const run = async () => {
      const zoomRounded = Math.round(zoom);
      for (let ci = 0; ci < ladder.length; ci += 1) {
        if (cancelled) return;
        const requested = ladder[ci];
        // The request bbox is the visible map's cells plus one rim at this candidate's factor, so a
        // fallback request asks for the tier it names rather than reusing the refused one's window.
        const tierWin = cellWindowWithRim(view, requested);
        const [[south, west], [north, east]] = windowLatLngBounds(tierWin, requested);
        const outcome = await readAt(requested, [west, south, east, north], zoomRounded);
        if (outcome === 'refused') {
          if (ci + 1 < ladder.length) continue; // ask again at the next coarser enabled factor
          // Every allowed factor was refused: the existing failed state shows. It is never the
          // empty state: `chunks` are untouched, so a previously drawn response stays drawn.
          commit({ status: 'failed', error: true, refreshing: false, requestedFactor: requested });
        }
        return;
      }
    };

    void run();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    on,
    listId,
    locationId,
    boundsKey,
    zoom,
    viewKey,
    selectionKey,
    efKey,
    factorsKey,
    switchCssPx,
    hysteresisZoom,
    locationBounds,
    view,
    selection,
    factors,
    // A clear's signal is a request input: a clear must re-run the read, not just re-render.
    input.reloadKey,
    // The mode is a request input, not a display preference: switching max/auto re-runs the request.
    cellDetailMode,
    // The ratio and native are request inputs too: a display change (or a ladder whose finest
    // factor is not 1) changes which candidates are admissible.
    devicePixelRatio,
    nativeFactor,
    oneScreenPixelCssPx,
  ]);

  // The readiness loop shares none of the drawn effect's dependencies (no `view`, `zoom` or
  // selection). That independence is the point: a Location whose footprint is larger than the
  // drawer's view, or whose fit zoom is below the draw floor, still has its whole footprint read.
  const readinessFloorCssPx = meta?.viz?.draw_floor_css_px;
  useEffect(() => {
    let cancelled = false;
    const commit = (patch: Partial<VizgridMapState>) => {
      if (cancelled) return;
      const next = { ...stateRef.current, ...patch, ...claimPatch(stateRef.current, patch) };
      stateRef.current = next;
      setState(next);
    };

    // A change of `reloadKey` drops the readiness job (and, below, commits `pending`), so readiness
    // is re-derived from the store instead of standing on chunks decoded before the clear. Without
    // this, a cleared footprint would keep its pre-clear `answered` outcome and the export would
    // stay READY.
    if (input.reloadKey !== readinessReloadKeyRef.current) {
      readinessReloadKeyRef.current = input.reloadKey;
      readinessJobRef.current = null;
    }

    if (!on || !input.readiness) {
      readinessJobRef.current = null;
      if (stateRef.current.readiness !== null) commit({ readiness: null });
      return;
    }

    const bounds = locationBounds;
    if (locationId == null || bounds == null) {
      readinessJobRef.current = null;
      commit({ readiness: null });
      return;
    }

    const fR = readinessFactor(factors);
    const B = footprintB(bounds[0], bounds[1], bounds[2], bounds[3]);
    const readinessWindow: NativeWindow = {
      row0: B.row0 / fR,
      col0: B.col0 / fR,
      row1: B.row1 / fR,
      col1: B.col1 / fR,
    };
    const floorCssPx = readinessFloorCssPx ?? VIZGRID_DRAW_FLOOR_CSS_PX;
    const zR = readinessZoom(fR, floorCssPx);
    const blocks = readinessBlocks(B, fR);
    // The same `ef` suffix the drawn key carries, so an off->on switch never reuses a pre-EF job nor joins a non-EF ensure.
    const ensureKey = `${listId}${KEY_SEP}${locationId}${KEY_SEP}${fR}${efOn ? `${KEY_SEP}ef` : ''}`;
    const controller = new AbortController();

    const pending = (): VizgridReadiness => ({
      locationId,
      factor: fR,
      window: readinessWindow,
      outcome: 'pending',
      layers: [],
      chunks: {},
    });
    commit({ readiness: pending() });

    const run = async () => {
      let job: JobHandle | null =
        readinessJobRef.current && readinessJobRef.current.key === ensureKey
          ? readinessJobRef.current
          : null;
      if (!job) {
        try {
          const answer = await ensureOnce(ensureKey, () => postVizEnsure(listId, locationId, fR, efOn ? { efLookback: true } : undefined));
          if (cancelled) return;
          job = { key: ensureKey, jobId: answer.job_id, state: answer.job_state, persist: null };
          readinessJobRef.current = job;
        } catch (err) {
          if (cancelled || isAbort(err)) return;
          // A refused ensure leaves no job, and the blocks are still read (without `job`) so the
          // store's own cells decide the outcome.
          job = null;
          readinessJobRef.current = null;
        }
      }
      // A job the ensure itself reports failed is a terminal failure: no export rides on a failed
      // calculation.
      if (job && job.state === 'failed') {
        commit({ readiness: { ...pending(), outcome: 'failed' } });
        return;
      }

      let reReads = 0;
      let reEnsured = false;

      for (;;) {
        if (cancelled) return;
        const sendJob = job != null && job.state !== 'ready';
        const answers: VizCellsResponse[] = [];
        let anyComputing = false;
        // The job state is the aggregate over the blocks, not the last block's answer. One block can
        // be ready while another still computes; letting the last answer overwrite `job.state` would
        // drop `job=` on the next pass and commit 'answered' over cells that are still undetermined.
        let allReady = true;
        let expired = false;
        let failed = false;

        for (const block of blocks) {
          let response: VizCellsResponse;
          try {
            response = await getVizCells(
              listId,
              {
                factor: fR,
                zoom: zR,
                bbox: block.bbox,
                // The same ratio on the readiness read: every cells request carries it.
                dpr: devicePixelRatio,
                ...(efOn ? { ef_tcl_years: efYears } : {}),
                ...(sendJob ? { job: job!.jobId } : {}),
              },
              { signal: controller.signal },
            );
          } catch (err) {
            if (cancelled || isAbort(err)) return;
            failed = true;
            break;
          }
          if (cancelled) return;
          // A `below_draw_floor` answer carries no chunks; reading it as "every cell in no chunk"
          // would pin the Location at UNAVAILABLE for its lifetime, so it counts as a failed read.
          if (response.state === 'below_draw_floor') {
            failed = true;
            break;
          }
          if (response.served_factor !== fR) {
            failed = true;
            break;
          }
          if (response.job_state === 'failed') {
            failed = true;
            break;
          }
          if (response.job_state === 'expired') expired = true;
          if (response.job_state === 'computing') anyComputing = true;
          if (response.job_state !== 'ready') allReady = false;
          answers.push(response);
        }

        // The job is ready only when every block is ready; any computing (or job-less) block keeps
        // `job=` on the next pass. Set once, after the loop.
        if (job && !failed) job.state = allReady && !anyComputing ? 'ready' : 'computing';

        if (failed) {
          commit({ readiness: { ...pending(), outcome: 'failed' } });
          return;
        }

        if (expired) {
          if (reEnsured) {
            // One re-ensure per cycle: a server that keeps expiring ends the cycle instead of
            // restarting the 20-read budget forever.
            commit({ readiness: { ...pending(), outcome: 'timed_out' } });
            return;
          }
          reEnsured = true;
          readinessJobRef.current = null;
          try {
            const answer = await ensureOnce(ensureKey, () => postVizEnsure(listId, locationId, fR, efOn ? { efLookback: true } : undefined));
            if (cancelled) return;
            job = { key: ensureKey, jobId: answer.job_id, state: answer.job_state, persist: null };
            readinessJobRef.current = job;
          } catch (err) {
            if (cancelled || isAbort(err)) return;
            commit({ readiness: { ...pending(), outcome: 'failed' } });
            return;
          }
          if (cancelled) return;
          commit({ readiness: pending() });
          continue;
        }

        if (anyComputing) {
          commit({ readiness: pending() });
          reReads += 1;
          if (reReads > VIZGRID_POLL_CAP) {
            commit({ readiness: { ...pending(), outcome: 'timed_out' } });
            return;
          }
          await sleep(VIZGRID_POLL_MS, controller.signal);
          continue;
        }

        const merged = mergeReadinessAnswers(answers);
        commit({
          readiness: { ...pending(), outcome: 'answered', layers: merged.layers, chunks: merged.chunks },
        });
        return;
      }
    };

    void run();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    on,
    input.readiness,
    // A clear's signal is a request input for the readiness read too: a clear must re-ask the store
    // whether the footprint is still export-ready.
    input.reloadKey,
    listId,
    locationId,
    boundsKey,
    factorsKey,
    readinessFloorCssPx,
    locationBounds,
    factors,
    // The readiness read carries the ratio too, so the claim it stamps is the same one.
    devicePixelRatio,
    nativeFactor,
    // The EF request is a readiness input too: a change commits `pending` and re-reads.
    efKey,
  ]);

  return state;
}
