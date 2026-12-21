// SPDX-License-Identifier: Apache-2.0

import React, { useEffect, useReducer, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  getDatasetProfiles,
  getUploadReadiness,
  inspectUpload,
  submitUpload,
  type UploadReadiness,
} from '../api/endpoints';
import {
  crsBlocksSubmit,
  crsDeclarationReducer,
  crsFormValue,
  declarationForSubject,
  initialCrsDeclaration,
} from '../lib/crsDeclaration';
import {
  effectiveColumn,
  fieldMapPayload,
  fieldMapReducer,
  geometrySource,
  initialFieldMapState,
  isPointSource,
  liveState,
  methodOf,
  subjectOf,
  type GeometrySubject,
} from '../lib/geomSelection';
import { useUnits } from '../lib/meta';
import { issueSubject } from '../lib/requestSubject';
import {
  type CrsChoices,
  type CrsHint,
  type CrsPolicy,
} from '../lib/selectionInputs';
import {
  buildSingleLocationGeoJson,
  ManualCoordinateError,
  type GeometryMode,
  type LatLonPair,
} from '../lib/manualGeoJson';
import { setPendingUploadJobId } from '../lib/uploadSession';
import { getUploadErrorCopy } from '../lib/uploadErrors';
import { day } from '../lib/dataUsed';
import type {
  FieldMapProposal,
  SizeReadback,
  SizingSpec,
  UploadError,
  UploadJobStatus,
  UploadResult,
  ProfileActive,
} from '../types/results';
import { COMMODITY_NAME_KEYS, proposalForAnalyses } from '../lib/efFieldMap';
import FieldMapSurface from './FieldMapSurface';
import RunSetupNotice from './RunSetupNotice';
import { ManualBlock } from './NewListShell.manualBlock';
import { GeneralSizePanel, SizeEntryFieldset } from './NewListShell.sizePanels';
import {
  EMPTY_SIZING,
  nextSizingPatchForKind,
  valueProblem,
  minFor,
  type SizeKind,
} from './NewListShell.sizing';
import {
  AnalysingView,
  CommittingView,
  ReviewView,
  SourceCrsField,
  UploadErrorView,
  UploadSuccessView,
  UploadingView,
  isReviewComplete,
} from './NewListShell.views';
import { computeManualValidation } from './NewListShell.manualValidation';
import { useSizeReadbackEffect, useSizeSuggestionEffect, useUnitReconcileEffects } from './NewListShell.sizingEffects';
import { useUploadJob, type UploadFlowStatus } from './NewListShell.uploadJob';
import {
  deriveCrsInput,
  deriveFieldMap,
  inspectFailureKind,
  isStructuralGeometryTarget,
} from './NewListShell.derive';
import '../styles/NewListShell.css';

export { nextSizingPatchForKind, shouldConsumeSuggestionMarker } from './NewListShell.sizing';

export const ACCEPT = '.zip,.geojson,.json,.csv,.xlsx,.kml';

export interface NewListShellProps {
  /**
   * Re-enables the hidden single-column geometry ("location shape in one column") mapping
   * option in the field-map step. Defaults to hidden (see SINGLE_COLUMN_GEOMETRY_VISIBLE in
   * FieldMapSurface).
   */
  singleColumnGeometryVisible?: boolean;
}

type ListCheckRefusal = {
  cause: string | null;
  usedListFrom: string | null;
  file: File;
  sizing: SizingSpec;
  formKey: string;
  acknowledgeCost: boolean;
};

const NewListShell: React.FC<NewListShellProps> = ({ singleColumnGeometryVisible }) => {
  const [file, setFile] = useState<File | null>(null);
  const [listName, setListName] = useState('');
  const [commodity, setCommodity] = useState('');
  const [sizing, setSizing] = useState<SizingSpec>(EMPTY_SIZING);
  const [sizingOpen, setSizingOpen] = useState(false);
  const [readback, setReadback] = useState<SizeReadback | null>(null);
  const [readbackFailed, setReadbackFailed] = useState(false);
  const [status, setStatus] = useState<UploadFlowStatus>('idle');
  const [result, setResult] = useState<UploadResult | null>(null);
  const [jobStatus, setJobStatus] = useState<UploadJobStatus | null>(null);
  const [uploadError, setUploadError] = useState<UploadError | null>(null);
  const [listCheckRefusal, setListCheckRefusal] = useState<ListCheckRefusal | null>(null);
  const [crs, dispatchCrs] = useReducer(crsDeclarationReducer, initialCrsDeclaration);
  const [softNote, setSoftNote] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<UploadReadiness | null>(null);
  const [listCheckAck, setListCheckAck] = useState(false);
  const [activeProfile, setActiveProfile] = useState<ProfileActive | null>(null);
  const [proposalRaw, setProposal] = useState<FieldMapProposal | null>(null);
  const [analysesEf, setAnalysesEf] = useState(false);
  const proposal = proposalForAnalyses(proposalRaw, analysesEf);
  const [inspectFailed, setInspectFailed] = useState(false);
  const epochRef = useRef(0);
  const [epoch, setEpoch] = useState(0);
  const [raw, dispatchFieldMap] = useReducer(fieldMapReducer, initialFieldMapState(0));
  const live = liveState(raw, epoch);
  const [showAdvanced, setShowAdvanced] = useState(false);
  // The Area/Radius kind is a view over the SizingSpec, not a second sizing state: there is
  // exactly one `sizing`, one `readback` and one submitted object.
  //
  // `null` until the user declares it. Nothing is pre-selected, because the kind determines
  // the unit; pre-selecting it would default the unit by the back door.
  const [sizeKind, setSizeKind] = useState<SizeKind | null>(null);
  const { t } = useTranslation('lists');

  // Read the dataset readiness once, on open: with no AWS key for the WRI online datasets the page
  // states the named refusal before either creation block can submit.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const body = await getUploadReadiness();
        if (alive) setReadiness(body);
      } catch {
        // A readiness read that cannot answer never blocks creation; the job path still names a failure.
        if (alive) setReadiness(null);
      }
    })();
    return () => { alive = false; };
  }, []);

  // The profile list read supplies the load date and as-of date for the Global Settings statement (read only).
  useEffect(() => {
    let alive = true;
    void getDatasetProfiles()
      .then((list) => { if (alive && list) setActiveProfile(list.active); })
      .catch(() => { /* a failed profile list leaves dates named as not recorded */ });
    return () => { alive = false; };
  }, []);

  const keyGateBlocks = readiness?.ready === false;
  const keyGateCopy = getUploadErrorCopy(readiness?.code ?? 'DATASETS_KEY_MISSING');
  const willReadList = readiness?.will_read_list === true;
  const listCheckBlocked = willReadList && !listCheckAck;

  // Which creation block is live. The upload block is the default; the manual block is first
  // in DOM order but becomes active only when the user chooses it.
  const [mode, setMode] = useState<'upload' | 'manual'>('upload');
  const [manualGeometry, setManualGeometry] = useState<GeometryMode | null>(null);
  const [manualLat, setManualLat] = useState('');
  const [manualLon, setManualLon] = useState('');
  // The polygon editor starts at the 3-pair floor; the user adds more from there.
  const emptyManualPairs = (): LatLonPair[] => [
    { lat: '', lon: '' },
    { lat: '', lon: '' },
    { lat: '', lon: '' },
  ];
  const [manualPairs, setManualPairs] = useState<LatLonPair[]>(() => emptyManualPairs());
  // The manual block's single refusal/error surface. The global `uploadError` + UploadErrorView
  // path lives inside the upload block and is invisible in manual mode, and the inline
  // `manualBlockedReason` only covers the fail-closed gate, so anything a manual submission
  // refuses (build refusal, submission failure) lands here. It is cleared on mode switch and
  // on input edit so it never goes stale.
  const [manualError, setManualError] = useState<string | null>(null);
  // A manual job the server accepted for the current input. It stays set through an input
  // edit so a later failure is still reported, and it is what keeps the submit button locked
  // until that edit. `manualJobEditedSinceSubmit` records the edit; the lock is the pair
  // (accepted and not edited), so a failure after an edit still shows without re-locking.
  const manualJobAcceptedRef = useRef(false);
  const [manualJobEditedSinceSubmit, setManualJobEditedSinceSubmit] = useState(false);

  // The API-published unit domain. `null` means meta has not arrived; the sizing controls
  // render disabled and the frontend supplies no list of its own.
  const publishedUnits = useUnits();
  const unitsUnavailable = publishedUnits === null;
  const bufferUnits = publishedUnits?.buffer ?? [];
  const unitsForKind = (kind: SizeKind | null): string[] => (
    kind === null ? [] : publishedUnits?.[kind] ?? []
  );
  const sizeUnits = unitsForKind(sizeKind);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const submittingRef = useRef(false);
  const listCheckRefusalRef = useRef(false);
  const liveSubjectRef = useRef<GeometrySubject>(subjectOf(live));
  const appliedSuggestionRef = useRef<string | null>(null);
  const lastDispatchedCrsInputKeyRef = useRef<string | null>(null);

  type CrsInput = {
    subject: GeometrySubject;
    policy: CrsPolicy;
    choices: CrsChoices;
    hint: CrsHint;
  };

  const mutationLocked = (
    status === 'uploading'
    || status === 'analysing'
    || status === 'awaiting_commit'
    || status === 'committing'
  );

  const {
    jobIdRef,
    crsRequestByJobRef,
    stopPolling,
    invalidatePollGeneration,
    dropJobReference,
    applyError,
    pollOnce,
    startPolling,
    onCancelRunning,
    onHaltRunning,
    onCommit,
    onDiscardAtReview,
  } = useUploadJob({
    t,
    liveSubjectRef,
    setStatus,
    setJobStatus,
    setResult,
    setUploadError,
    setSoftNote,
    dispatchCrs,
    canceledNote: t('upload.canceledNote'),
  });

  const bumpEpoch = (): number => {
    epochRef.current += 1;
    setEpoch(epochRef.current);
    return epochRef.current;
  };

  const resetFieldMap = () => {
    const next = bumpEpoch();
    dispatchFieldMap({ type: 'RESET', subject: next });
    setProposal(null);
    setInspectFailed(false);
    setShowAdvanced(false);
    appliedSuggestionRef.current = null;

    const supersededJobId = jobIdRef.current;
    if (supersededJobId) {
      invalidatePollGeneration();
      stopPolling();
      dropJobReference(supersededJobId);
      setJobStatus(null);
    }

    // A new file invalidates the size entered for the previous one; the size lives in the
    // one SizingSpec, so clearing it clears the readback with it.
    setSizeKind(null);
    setSizing(EMPTY_SIZING);
    setReadback(null);
    setReadbackFailed(false);
  };

  // ── Sizing ─────────────────────────────────────────────────────────────────
  const patchSizing = (patch: Partial<SizingSpec>) => {
    if (mutationLocked) return;
    setSizing((prev) => ({ ...prev, ...patch }));
  };

  const sizeValueEntered = sizing.size_source === 'manual' && sizing.size_value.trim() !== '';
  const sizeColumnEntered = sizing.size_source === 'column' && sizing.size_column.trim() !== '';

  // Numeric contract, evaluated against the unit the kind determined.
  const sizeValueProblem = valueProblem(sizing.size_value, sizing.size_unit);
  const bufferValueProblem = sizing.buffer_enabled
    ? valueProblem(sizing.buffer_value, sizing.buffer_unit)
    : null;

  // The unit-missing state exists only on the multi-unit fallback path: with one unit per
  // kind the unit is set programmatically from the kind, so it can never be absent.
  const sizeUnitMissing = (sizeValueEntered || sizeColumnEntered) && !sizing.size_unit
    && sizeUnits.length > 1;

  // The kind determines the unit, so the kind is what can be missing. The entry field stays
  // disabled until a kind exists, so a value input is never enabled beside an absent unit.
  const valueProblemReason = (problem: 'positive' | 'minimum' | null, unit: string): string | null => {
    if (problem === null) return null;
    if (problem === 'positive') return t('upload.size.valueMustBePositive');
    return t('upload.size.valueBelowMinimum', {
      min: minFor(unit),
      unit: t(`upload.size.unit.${unit}`),
    });
  };

  useSizeReadbackEffect({ sizing, sizeValueProblem, bufferValueProblem, setReadback, setReadbackFailed });

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (mutationLocked) return;

    const next = e.target.files?.[0] ?? null;

    if (!next && file) return;

    const sameFile = Boolean(
      next
      && file
      && next.name === file.name
      && next.size === file.size
      && next.lastModified === file.lastModified,
    );
    if (sameFile) return;

    setFile(next);
    setUploadError(null);
    setSoftNote(null);
    dispatchCrs({ type: 'FILE_CHANGED' });
    resetFieldMap();
    if (status === 'error') setStatus('idle');
    if (next) void loadProposal(next, epochRef.current);
  };

  /**
   * Ask the backend resolver what it proposes for the chosen file.
   * Inspect failures never block upload. The kill-switch is the only silent path,
   * and it must identify itself with a machine-readable reason.
   */
  const loadProposal = async (chosen: File, requested: number) => {
    try {
      const next = await inspectUpload(chosen);
      if (requested !== epochRef.current) return;
      if (next && next.supported) {
        setProposal({
          ...next,
          sample_rows: next.sample_rows ?? [],
          size_suggestion: next.size_suggestion ?? null,
          targets: next.targets.map((row) => ({
            ...row,
            required: row.required ?? (row.group === 'geometry' || isStructuralGeometryTarget(row.target)),
            group: row.group ?? null,
          })),
        });
      } else {
        setProposal(null);
      }
      setInspectFailed(false);
    } catch (err) {
      if (requested !== epochRef.current) return;
      setProposal(null);
      const kind = inspectFailureKind(err);
      setInspectFailed(kind === 'failed');
      if (kind === 'uploadsDisabled') { setUploadError(err as UploadError); setStatus('error'); }
    }
  };

  const targetColumn = (target: string): string => effectiveColumn(live, proposal, target);

  const setTargetColumn = (target: string, column: string) => {
    if (mutationLocked) return;
    dispatchFieldMap({ type: 'EDIT_TARGET', target, column });
  };

  const {
    resolvedTargets,
    geometryInvariantConfident,
    missingRequiredTargets,
  } = deriveFieldMap(live, proposal);

  const pointSource = isPointSource(live, proposal);

  // The contextual prompt: the mapped geometry source is a lat/lon point pair and nothing
  // supplies a size, so a size must be asked for. This edits the same SizingSpec as the
  // general sizing section; it is a second place to enter it, never a second sizing object,
  // and the two are mutually exclusive on screen.
  const sizeEntryVisible = Boolean(proposal?.size_entry_enabled) && pointSource;

  const inspectFailureProposal: FieldMapProposal | null = inspectFailed
    ? {
      format: 'unknown',
      supported: true,
      header: [],
      targets: [],
      geometry_source: null,
      notes: [],
      sample_rows: [],
      size_suggestion: null,
      size_entry_enabled: false,
    }
    : null;

  const visibleProposal = proposal ?? inspectFailureProposal;
  const availableSizeColumns = proposal?.header ?? [];
  const hasSizeColumns = availableSizeColumns.length > 0;

  const confidentlyMapped = !proposal
    || (
      resolvedTargets
        .filter((row) => row.required && !isStructuralGeometryTarget(row.target))
        .every((row) => row.confident)
      && geometryInvariantConfident
      && (!sizeEntryVisible || proposal.size_suggestion != null)
    );

  const sizeNumber = Number.parseFloat(sizing.size_value);
  const sizeValueValid = Number.isFinite(sizeNumber) && sizeNumber > 0 && sizeValueProblem === null;
  const sizeManualReady = sizing.size_source === 'manual'
    && sizeValueValid
    && sizing.size_unit !== ''
    && sizeKind !== null;
  const sizeColumnReady = sizing.size_source === 'column'
    && sizing.size_column.trim() !== ''
    && sizing.size_unit !== ''
    && sizeKind !== null;
  // Elsewhere sizing is optional; on the contextual surface it gates submit.
  const sizeReady = !sizeEntryVisible || sizeManualReady || sizeColumnReady;

  // A kind is needed wherever a size is being asked for at all: always on the contextual
  // (required) surface, and on the general panel as soon as a size source is chosen.
  const sizingRequested = sizeEntryVisible || sizing.size_source !== 'none' || sizing.buffer_enabled;
  const sizeKindNeeded = sizeEntryVisible || sizing.size_source !== 'none';
  const sizeKindMissing = sizeKindNeeded && sizeKind === null;

  // Priority order: no domain at all > no kind > no unit (multi-unit path only) > bad numbers.
  const sizingBlockedReason = sizingRequested && unitsUnavailable
    ? t('upload.size.unitsUnavailable')
    : sizeKindMissing
      ? t('upload.size.kindRequired')
      : sizeUnitMissing
        ? t('upload.size.unitRequired')
        : valueProblemReason(sizeValueProblem, sizing.size_unit)
          ?? valueProblemReason(bufferValueProblem, sizing.buffer_unit);

  const {
    crsPolicy,
    crsChoices,
    crsHint,
    freezeCrsDerivation,
    crsInputKey,
  } = deriveCrsInput(uploadError, live, proposal);
  const liveSubject = subjectOf(live);
  liveSubjectRef.current = liveSubject;
  const liveCrsDeclaration = declarationForSubject(crs, liveSubject);
  const crsInputForDispatch = React.useMemo<CrsInput>(() => ({
    subject: liveSubject,
    policy: crsPolicy,
    choices: crsChoices,
    hint: crsHint,
  }), [crsInputKey]);

  const submitBlocked = !file
    || missingRequiredTargets.length > 0
    || !sizeReady
    || !!sizingBlockedReason
    || crsBlocksSubmit(crs, liveSubject, crsPolicy, crsChoices)
    || listCheckBlocked;

  const onPickSourceCrs = (value: string) => {
    if (mutationLocked) return;
    dispatchCrs({ type: 'PICKED', value, issuedFor: issueSubject(subjectOf(live)) });
  };

  useEffect(() => {
    if (freezeCrsDerivation) return;
    if (lastDispatchedCrsInputKeyRef.current === crsInputKey) return;
    lastDispatchedCrsInputKeyRef.current = crsInputKey;
    dispatchCrs({ type: 'GEOMETRY_SUBJECT_CHANGED', ...crsInputForDispatch });
  }, [freezeCrsDerivation, crsInputKey, crsInputForDispatch]);

  const { manualSubmitBlocked, manualBlockedReason } = computeManualValidation({
    t,
    listName,
    manualGeometry,
    manualLat,
    manualLon,
    manualPairs,
    unitsUnavailable,
    sizing,
    sizeKind,
    sizeValueValid,
    sizeValueProblem,
    valueProblemReason,
  });
  const manualJobLocked = manualJobAcceptedRef.current && !manualJobEditedSinceSubmit;
  const manualSubmitLocked = manualSubmitBlocked
    || (mode === 'manual' && mutationLocked)
    || manualJobLocked
    || listCheckBlocked;

  useSizeSuggestionEffect({
    proposal,
    sizeEntryVisible,
    publishedUnits,
    unitsForKind,
    sizeKind,
    sizing,
    patchSizing,
    setSizeKind,
    appliedSuggestionRef,
  });

  const onSizeKindChange = (kind: SizeKind) => {
    if (mutationLocked) return;
    // Choosing one kind clears the other, unit included (no unit may survive a switch).
    // The new kind's unit is applied straight away: it is the determined unit, not a default,
    // being the only member of the API-published list for the kind the user just declared.
    const next = unitsForKind(kind);
    setSizeKind(kind);
    patchSizing(nextSizingPatchForKind(sizing, next));
  };

  // Switching creation blocks clears the other block's entered values, so no submission can
  // carry both surfaces' state.
  const switchMode = (next: 'upload' | 'manual') => {
    if (next === mode) return;
    setMode(next);
    setUploadError(null);
    setSoftNote(null);
    setManualError(null);
    setManualJobEditedSinceSubmit(false);
    manualJobAcceptedRef.current = false;
    if (next === 'manual') {
      // The emissions opt-in belongs to the upload block only.
      setAnalysesEf(false);
      setManualGeometry(null);
      setManualLat('');
      setManualLon('');
      setManualPairs(emptyManualPairs());
      setSizeKind(null);
      patchSizing(EMPTY_SIZING);
    } else {
      resetFieldMap();
    }
    if (status === 'error') setStatus('idle');
  };

  // Within the manual block, choosing a geometry mode clears the other mode's values; the
  // point size lives in the one SizingSpec, so choosing polygon clears it.
  const onManualGeometryChange = (g: GeometryMode) => {
    setManualGeometry(g);
    setManualError(null);
    setManualJobEditedSinceSubmit(true);
    if (g === 'polygon') {
      setManualLat('');
      setManualLon('');
      setSizeKind(null);
      patchSizing(EMPTY_SIZING);
    } else {
      setManualPairs(emptyManualPairs());
    }
  };

  const setPair = (i: number, patch: Partial<LatLonPair>) => {
    setManualPairs((prev) => prev.map((p, idx) => (idx === i ? { ...p, ...patch } : p)));
  };
  const setPairLat = (i: number, v: string) => setPair(i, { lat: v });
  const setPairLon = (i: number, v: string) => setPair(i, { lon: v });
  const addPair = () => setManualPairs((prev) => [...prev, { lat: '', lon: '' }]);
  const removePair = (i: number) =>
    setManualPairs((prev) => (prev.length <= 3 ? prev : prev.filter((_, idx) => idx !== i)));

  // A manual refusal/error must not persist once the user changes the input: any edit to the
  // manual block's inputs clears `manualError` and releases the submit lock. The accepted-job
  // marker is kept: an edit during a running job must not silence its later failure. The
  // error itself is not a dependency (it appears on submit and drains on the next edit).
  useEffect(() => {
    if (manualError && mode === 'manual') setManualError(null);
    setManualJobEditedSinceSubmit(true);
  }, [
    listName,
    manualGeometry,
    manualLat,
    manualLon,
    manualPairs,
    sizeKind,
    sizing.size_source,
    sizing.size_value,
    sizing.size_unit,
  ]);

  // A job failure is reported by the shared upload-job lifecycle (status `error` plus the
  // normalized `uploadError`), not by `runSubmission`'s accepted/refused return. Reuse the
  // upload error copy on the manual block's single error surface. The accepted marker stays
  // set, so the lock still holds until the input changes (the effect above releases it).
  useEffect(() => {
    if (mode !== 'manual') return;
    if (status !== 'error' || !uploadError) return;
    if (!manualJobAcceptedRef.current) return;
    const copy = getUploadErrorCopy(uploadError.code);
    setManualError(`${copy.title} ${copy.action} (${uploadError.code})`);
  }, [mode, status, uploadError]);

  useUnitReconcileEffects({ sizeUnits, bufferUnits, sizing, patchSizing });

  // The exact form a submission sends. A refused list check may be retried only while this is unchanged; any
  // edit (file, sizing, CRS, geometry source, analyses, name or commodity) withdraws the earlier-list button.
  const submissionFormKey = (targetFile: File, targetSizing: SizingSpec): string => JSON.stringify([
    targetFile.name,
    targetFile.size,
    targetFile.lastModified,
    targetSizing,
    fieldMapPayload(live, proposal),
    crsFormValue(crs, liveSubject),
    geometrySource(live, proposal),
    mode === 'upload' && analysesEf,
    mode,
    listName,
    commodity,
  ]);

  /**
   * The one submission engine. Both creation blocks call this same function, which owns job
   * creation, polling, review, commit and success, so there is one pipeline and one producer.
   * The manual block supplies its own sizing (empty for polygons) while the field map, source
   * CRS and geometry source are derived from the live state, so both blocks share identical
   * subject-scoped semantics.
   */
  const runSubmission = async (
    targetFile: File,
    targetSizing: SizingSpec,
    useListFrom?: string | null,
    acknowledgeCostOverride?: boolean,
  ): Promise<boolean> => {
    // The re-entrancy lock is not managed here; onSubmit owns it. It gates on the block
    // first, then engages the lock exactly once for a real submission and releases it in a
    // single finally. runSubmission only performs the submission side effects and reports
    // success (true) or failure (false) so the manual block can surface a visible refusal
    // (the global UploadErrorView is upload-block-only).

    // Computed once per submission so the issued-for token, the source CRS and the geometry
    // source all key to the live subject.
    const issuedFor = issueSubject(subjectOf(live));
    const sourceCrs = crsFormValue(crs, liveSubject);
    const selectedGeometrySource = geometrySource(live, proposal);
    const acknowledgeCost = acknowledgeCostOverride
      ?? (readiness?.will_read_list === true && listCheckAck);

    setStatus('uploading');
    setUploadError(null);
    setListCheckRefusal(null);
    listCheckRefusalRef.current = false;
    setSoftNote(null);
    setResult(null);
    setJobStatus(null);
    if (mode === 'manual') {
      // A new submission is a new subject for the lock: no accepted job and no edit yet.
      manualJobAcceptedRef.current = false;
      setManualJobEditedSinceSubmit(false);
    }
    dispatchCrs({ type: 'SUBMITTED' });

    try {
      const accepted = await submitUpload(
        targetFile,
        listName,
        commodity,
        targetSizing,
        fieldMapPayload(live, proposal),
        sourceCrs || undefined,
        selectedGeometrySource,
        mode === 'upload' && analysesEf,
        useListFrom,
        acknowledgeCost,
      );
      dispatchCrs({ type: 'ACCEPTED' });
      if (mode === 'manual') manualJobAcceptedRef.current = true;
      jobIdRef.current = accepted.job_id;
      crsRequestByJobRef.current.set(accepted.job_id, issuedFor);
      setPendingUploadJobId(accepted.job_id);
      setStatus('analysing');
      setJobStatus({
        job_id: accepted.job_id,
        state: accepted.state,
        records_total: 0,
        records_processed: 0,
        locations_ok: null,
        locations_error: null,
        report_ready: false,
        records: null,
        list_id: accepted.list_id,
        run_id: null,
        list_status: null,
        computed: null,
        total: null,
        code: null,
        message: null,
        detail: null,
      });
      const shouldContinue = await pollOnce();
      if (shouldContinue) startPolling();
      return true;
    } catch (err) {
      const refused = err as { code?: unknown; detail?: Record<string, unknown> | null };
      if (refused?.code === 'RERUN_LIST_CHECK_FAILED') {
        listCheckRefusalRef.current = true;
        // The submission was not accepted, so the declared CRS is editable again (the same failure recovery
        // every other submit error gets); its value is unchanged, so the earlier-list form key still matches.
        dispatchCrs({ type: 'FAILED_OTHER' });
        setListCheckRefusal({
          cause: typeof refused.detail?.cause === 'string' ? refused.detail.cause : null,
          usedListFrom: typeof refused.detail?.used_list_from === 'string' ? refused.detail.used_list_from : null,
          file: targetFile,
          sizing: targetSizing,
          formKey: submissionFormKey(targetFile, targetSizing),
          acknowledgeCost,
        });
        // The list-check refusal is the one notice for this failure: never the generic upload error too.
      } else {
        applyError(err, issuedFor);
      }
      setStatus('error');
      return false;
    }
  };

  const retryWithEarlierList = async () => {
    if (!listCheckRefusal || submittingRef.current) return;
    const { file: targetFile, sizing: targetSizing, usedListFrom, acknowledgeCost } = listCheckRefusal;
    submittingRef.current = true;
    try {
      await runSubmission(targetFile, targetSizing, usedListFrom, acknowledgeCost);
    } finally {
      submittingRef.current = false;
    }
  };

  const listCheckFormChanged = listCheckRefusal
    ? submissionFormKey(listCheckRefusal.file, listCheckRefusal.sizing) !== listCheckRefusal.formKey
      || (mode === 'upload' && (
        !file
        || file.name !== listCheckRefusal.file.name
        || file.size !== listCheckRefusal.file.size
        || file.lastModified !== listCheckRefusal.file.lastModified
        || JSON.stringify(sizing) !== JSON.stringify(listCheckRefusal.sizing)
      ))
    : false;

  /**
   * The manual submission as one flow: reset stale status/refusal, build the single-Feature
   * GeoJSON (the builder refuses invalid coordinates; a null is never a location), submit
   * through the one engine, and surface any refusal or failure through the manual block's
   * error surface. `manualSubmitBlocked` is the authoritative gate and is checked by onSubmit
   * before the lock is engaged.
   */
  const submitManual = async (): Promise<void> => {
    setStatus('idle');
    setManualError(null);
    setUploadError(null);
    setSoftNote(null);
    try {
      const built = buildSingleLocationGeoJson({
        name: listName,
        mode: manualGeometry as GeometryMode,
        point: manualGeometry === 'point' ? { lat: manualLat, lon: manualLon } : undefined,
        polygon: manualGeometry === 'polygon' ? manualPairs : undefined,
      });
      const synthesized = new File(
        [JSON.stringify(built.featureCollection)],
        built.fileName,
        { type: 'application/geo+json' },
      );
      // A point carries the manual SizingSpec (which the shared readback already previewed);
      // a polygon needs no sizing at all.
      const accepted = await runSubmission(
        synthesized,
        manualGeometry === 'point' ? sizing : EMPTY_SIZING,
      );
      // runSubmission reports failure, so the manual block shows it (never silent):
      if (!accepted && !listCheckRefusalRef.current) setManualError(t('upload.manual.submitFailed'));
    } catch (err) {
      // Backstop: the builder can never return null geometry, so a refusal here is a hard
      // stop with a visible, non-stale error and a clean status.
      setStatus('idle');
      setManualError(
        err instanceof ManualCoordinateError
          ? t('upload.manual.buildRefused')
          : t('upload.manual.submitFailed'),
      );
    }
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (keyGateBlocks) return;

    // Gate on the block first so the re-entrancy ref and the block guard (button `disabled`)
    // always agree. A refusal never engages the ref; a real submission engages it exactly once
    // below and releases it in the single finally, so no early-return path (blocked, build
    // refusal, exception) can leak or disagree with the ref.
    if (mode === 'manual') {
      if (manualSubmitLocked) return;
    } else if (!file || submitBlocked) {
      return;
    }

    if (submittingRef.current) return;
    submittingRef.current = true;
    try {
      if (mode === 'manual') {
        await submitManual();
      } else {
        // `file` is non-null here (gated above); captured for the shared engine.
        const upFile = file as File;
        await runSubmission(upFile, sizing);
      }
    } finally {
      submittingRef.current = false;
    }
  };

  if (status === 'uploading') {
    return <UploadingView fileName={file?.name} />;
  }

  if ((status === 'analysing' || status === 'awaiting_commit') && jobStatus && !isReviewComplete(jobStatus)) {
    return (
      <AnalysingView
        jobStatus={jobStatus}
        softNote={softNote}
        onCancel={onCancelRunning}
        onHalt={onHaltRunning}
      />
    );
  }

  if (status === 'awaiting_commit' && jobStatus) {
    return <ReviewView jobStatus={jobStatus} listName={listName} onCommit={onCommit} onDiscard={onDiscardAtReview} />;
  }

  if (status === 'committing') {
    return <CommittingView />;
  }

  if (status === 'success' && result) {
    return <UploadSuccessView result={result} />;
  }

  return (
    <div className="new-list-shell">
      <h1>{t('upload.createTitle')}</h1>
      {keyGateBlocks && (
        <div className="new-list-upload-hint" role="alert" data-testid="upload-key-gate">
          <strong>{keyGateCopy.title}</strong>
          <p>{keyGateCopy.body}</p>
          <p><Link to="/settings" className="list-link">{keyGateCopy.action}</Link></p>
        </div>
      )}
      {softNote && <p className="new-list-upload-hint">{softNote}</p>}
      {readiness && (
        <div className="new-list-upload-hint" data-testid="upload-list-check">
          <p data-testid="upload-list-check-read">
            {readiness.list_checked_at
              ? t('upload.listCheckedAt', { date: day(readiness.list_checked_at) ?? '' })
              : t('upload.listNotRead')}
          </p>
        </div>
      )}
      {readiness && (
        <RunSetupNotice
          setup={readiness.setup}
          active={activeProfile}
          surface="newList"
          willReadList={willReadList}
          listCheckCost={readiness.list_check_cost ?? null}
          showCost={willReadList}
          showCaption={willReadList}
          showAck={willReadList}
          localMayBill={willReadList}
          analysisCost={t('rerun.analysisCostUnknown')}
          ackChecked={listCheckAck}
          onAckChange={setListCheckAck}
          ackTestId="upload-list-check-ack"
          costTestId="upload-list-check-cost"
          captionTestId="upload-list-check-caption"
        />
      )}
      <form className="new-list-form" onSubmit={(e) => void onSubmit(e)}>
        {/* Two mutually exclusive creation blocks. The selector is one explicit choice;
            exactly one block's fields are live at a time. */}
        <fieldset className="new-list-block-select" data-testid="add-mode-select">
          <legend>{t('upload.manual.addMethodLegend')}</legend>
          <label className="new-list-block-option">
            <input
              type="radio"
              name="add-mode"
              value="manual"
              data-testid="add-mode-manual"
              checked={mode === 'manual'}
              onChange={() => switchMode('manual')}
            />
            <span>{t('upload.manual.blockTitle')}</span>
          </label>
          <label className="new-list-block-option">
            <input
              type="radio"
              name="add-mode"
              value="upload"
              data-testid="add-mode-upload"
              checked={mode === 'upload'}
              onChange={() => switchMode('upload')}
            />
            <span>{t('upload.manual.uploadBlockTitle')}</span>
          </label>
        </fieldset>

        {/* Manual block: first in DOM order. */}
        {mode === 'manual' && (
          <ManualBlock
            listName={listName}
            setListName={setListName}
            manualGeometry={manualGeometry}
            onManualGeometryChange={onManualGeometryChange}
            manualLat={manualLat}
            setManualLat={setManualLat}
            manualLon={manualLon}
            setManualLon={setManualLon}
            manualPairs={manualPairs}
            setPairLat={setPairLat}
            setPairLon={setPairLon}
            addPair={addPair}
            removePair={removePair}
            sizing={sizing}
            patchSizing={patchSizing}
            sizeKind={sizeKind}
            onSizeKindChange={onSizeKindChange}
            unitsUnavailable={unitsUnavailable}
            sizeUnits={sizeUnits}
            readback={readback}
            readbackFailed={readbackFailed}
            manualBlockedReason={manualBlockedReason}
            manualError={manualError}
          />
        )}

        {/* Upload block. */}
        {mode === 'upload' && (
          <section className="new-list-upload-block" data-testid="upload-block">
            <p className="new-list-shell-note">
              {t('upload.uploadInstructions')}
            </p>
            <div className="new-list-field">
              <span>{t('upload.fieldFile')}</span>
              <div className="new-list-file-picker">
                <button
                  type="button"
                  className="new-list-file-picker-button"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {t('upload.chooseFile')}
                </button>
                <input
                  ref={fileInputRef}
                  className="new-list-file-input"
                  type="file"
                  accept={ACCEPT}
                  onChange={onFileChange}
                  aria-label={t('upload.fieldFileAriaLabel')}
                />
              </div>
              {file && (
                <span className="new-list-upload-hint" data-testid="selected-file-name">
                  {t('upload.selectedFileLabel')}: {file.name}
                </span>
              )}
            </div>
            <label className="new-list-field">
              <span>{t('upload.fieldListName')} <em>{t('upload.fieldOptional')}</em></span>
              <input
                type="text"
                value={listName}
                onChange={(e) => setListName(e.target.value)}
                placeholder={t('upload.fieldListNamePlaceholder')}
              />
            </label>
            <label className="new-list-field">
              <span>{t('upload.fieldCommodity')} <em>{t('upload.fieldOptional')}</em></span>
              <input
                type="text"
                list={analysesEf ? 'new-list-commodity-names' : undefined}
                value={commodity}
                onChange={(e) => setCommodity(e.target.value)}
              />
            </label>
            <fieldset className="new-list-field new-list-analyses" data-testid="new-list-analyses">
              <legend>{t('table.colAnalyses')}</legend>
              <p className="new-list-upload-hint">{t('upload.ef.alwaysIncluded')}</p>
              <label className="new-list-analysis-option">
                <input
                  type="checkbox"
                  checked={analysesEf}
                  onChange={(e) => setAnalysesEf(e.target.checked)}
                />
                {' '}{t('upload.ef.checkbox')}
              </label>
              {analysesEf && (
                <>
                  <p className="new-list-upload-hint">{t('upload.ef.help')}</p>
                  <p className="new-list-upload-hint">{t('upload.ef.billing')}</p>
                  <datalist id="new-list-commodity-names">
                    {COMMODITY_NAME_KEYS.map((key) => (
                      <option key={key} value={t(`upload.ef.commodityNames.${key}`)} />
                    ))}
                  </datalist>
                  <p className="new-list-upload-hint">{t('upload.ef.commodityCustomNote')}</p>
                </>
              )}
            </fieldset>

        {inspectFailed && (
          <div className="new-list-upload-hint" role="alert" data-testid="field-map-inspect-failed">
            {t('upload.fieldMap.inspectFailed')}
            {' '}
            <button
              type="button"
              className="new-list-submit"
              data-testid="field-map-inspect-retry"
              onClick={() => {
                if (file) void loadProposal(file, epochRef.current);
              }}
            >
              {t('upload.fieldMap.inspectRetry')}
            </button>
          </div>
        )}

        {visibleProposal && (
          <section className="new-list-fieldmap" data-testid="field-map-step">
            <h2 className="new-list-fieldmap-title">{t('upload.fieldMap.title')}</h2>

            <FieldMapSurface
              proposal={visibleProposal}
              showAdvanced={showAdvanced}
              onShowAdvanced={() => setShowAdvanced(true)}
              targetColumn={targetColumn}
              methodOf={(row) => methodOf(live, row)}
              setTargetColumn={setTargetColumn}
              confidentlyMapped={confidentlyMapped}
              missingRequiredTargets={missingRequiredTargets}
              suppressCompletion={crsBlocksSubmit(crs, liveSubject, crsPolicy, crsChoices)}
              singleColumnGeometryVisible={singleColumnGeometryVisible}
            />

            {analysesEf && (proposal?.crop_yield_years?.length ?? 0) > 0 && (
              <p className="new-list-upload-hint" data-testid="field-map-yield-years">
                {t('upload.ef.yieldYears', { years: proposal!.crop_yield_years!.join(', ') })}
              </p>
            )}

            {sizeEntryVisible && (
              <SizeEntryFieldset
                sizing={sizing}
                patchSizing={patchSizing}
                sizeKind={sizeKind}
                onSizeKindChange={onSizeKindChange}
                unitsUnavailable={unitsUnavailable}
                sizeUnits={sizeUnits}
                bufferUnits={bufferUnits}
                availableSizeColumns={availableSizeColumns}
                readback={readback}
                readbackFailed={readbackFailed}
                sizingBlockedReason={sizingBlockedReason}
              />
            )}
          </section>
        )}

        {!sizeEntryVisible && (
          <GeneralSizePanel
            sizing={sizing}
            patchSizing={patchSizing}
            sizeKind={sizeKind}
            onSizeKindChange={onSizeKindChange}
            unitsUnavailable={unitsUnavailable}
            sizeUnits={sizeUnits}
            bufferUnits={bufferUnits}
            availableSizeColumns={availableSizeColumns}
            readback={readback}
            readbackFailed={readbackFailed}
            sizingBlockedReason={sizingBlockedReason}
            sizingOpen={sizingOpen}
            onToggleOpen={() => setSizingOpen((v) => !v)}
            hasSizeColumns={hasSizeColumns}
          />
        )}

        {status === 'error' && uploadError && !listCheckRefusal && (
          <>
            <UploadErrorView error={uploadError} />
            <SourceCrsField
              crs={liveCrsDeclaration}
              onPick={onPickSourceCrs}
            />
          </>
        )}
        {status === 'error' && listCheckRefusal && (
          <SourceCrsField
            crs={liveCrsDeclaration}
            onPick={onPickSourceCrs}
          />
        )}
        </section>
        )}

        {listCheckRefusal && (
          <div className="new-list-error" role="alert" data-testid="upload-list-check-refused">
            <p>
              {listCheckRefusal.cause
                ? t('upload.listCheckFailed', { cause: listCheckRefusal.cause })
                : t('upload.listCheckFailedNoCause')}
            </p>
            {listCheckRefusal.usedListFrom && !listCheckFormChanged && (
              <button
                type="button"
                data-testid="upload-use-earlier-list"
                onClick={() => void retryWithEarlierList()}
                disabled={mutationLocked}
              >
                {t('upload.useEarlierList', { date: day(listCheckRefusal.usedListFrom) ?? '' })}
              </button>
            )}
          </div>
        )}

        <div className="new-list-actions">
          <button
            type="submit"
            className="new-list-submit"
            disabled={keyGateBlocks || (mode === 'manual' ? manualSubmitLocked : submitBlocked)}
          >
            {mode === 'manual' ? t('upload.manual.submit') : t('upload.uploadAndAnalyse')}
          </button>
          <Link to="/" className="list-link">{t('upload.backToLists')}</Link>
        </div>
      </form>
    </div>
  );
};

export default NewListShell;
