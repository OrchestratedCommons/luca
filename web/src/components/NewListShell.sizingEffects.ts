// SPDX-License-Identifier: Apache-2.0

// Effects that keep the new-list form's sizing state consistent: the backend readback, the
// size-column suggestion and the unit reconciliation with the published unit domain.

import { useEffect } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { getSizeReadback } from '../api/endpoints';
import type { FieldMapProposal, SizeReadback, SizingSpec } from '../types/results';
import { shouldConsumeSuggestionMarker, type SizeKind } from './NewListShell.sizing';

const READBACK_DEBOUNCE_MS = 250;

type ValueProblem = 'positive' | 'minimum' | null;

/**
 * The readback comes only from the backend. When the call fails the unavailable state is
 * shown with no number; there is no local fallback.
 */
export const useSizeReadbackEffect = ({
  sizing,
  sizeValueProblem,
  bufferValueProblem,
  setReadback,
  setReadbackFailed,
}: {
  sizing: SizingSpec;
  sizeValueProblem: ValueProblem;
  bufferValueProblem: ValueProblem;
  setReadback: Dispatch<SetStateAction<SizeReadback | null>>;
  setReadbackFailed: Dispatch<SetStateAction<boolean>>;
}) => {
  useEffect(() => {
    const value = sizing.size_source === 'manual' ? sizing.size_value.trim() : '';
    const bufferValue = sizing.buffer_enabled ? sizing.buffer_value.trim() : '';
    // An inline-rejected value (0, or below the km minimum) is not sent. The backend would
    // refuse it correctly, but the refusal belongs in front of the user, not in a round-trip
    // that flashes an error where a readback should be.
    const wantSize = value !== '' && !!sizing.size_unit && sizeValueProblem === null;
    const wantBuffer = bufferValue !== '' && !!sizing.buffer_unit && bufferValueProblem === null;
    if (!wantSize && !wantBuffer) {
      setReadback(null);
      setReadbackFailed(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void getSizeReadback({
        size_value: wantSize ? value : undefined,
        size_unit: wantSize ? sizing.size_unit : undefined,
        buffer_value: wantBuffer ? bufferValue : undefined,
        buffer_unit: wantBuffer ? sizing.buffer_unit : undefined,
      })
        .then((rb) => {
          if (cancelled) return;
          setReadback(rb);
          setReadbackFailed(false);
        })
        .catch(() => {
          if (cancelled) return;
          setReadback(null);
          setReadbackFailed(true);
        });
    }, READBACK_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    sizing.size_source,
    sizing.size_value,
    sizing.size_unit,
    sizing.buffer_enabled,
    sizing.buffer_value,
    sizing.buffer_unit,
  ]);
};

/** Applies the backend's size-column suggestion to an untouched sizing form, once per suggestion. */
export const useSizeSuggestionEffect = ({
  proposal,
  sizeEntryVisible,
  publishedUnits,
  unitsForKind,
  sizeKind,
  sizing,
  patchSizing,
  setSizeKind,
  appliedSuggestionRef,
}: {
  proposal: FieldMapProposal | null;
  sizeEntryVisible: boolean;
  publishedUnits: unknown;
  unitsForKind: (kind: SizeKind | null) => string[];
  sizeKind: SizeKind | null;
  sizing: SizingSpec;
  patchSizing: (patch: Partial<SizingSpec>) => void;
  setSizeKind: Dispatch<SetStateAction<SizeKind | null>>;
  appliedSuggestionRef: MutableRefObject<string | null>;
}) => {
  useEffect(() => {
    if (!proposal || !sizeEntryVisible || !proposal.size_suggestion) return;
    const { column, kind } = proposal.size_suggestion;
    const marker = `${column}:${kind}`;
    const nextUnits = unitsForKind(kind);
    const nextUnit = nextUnits.length === 1 ? nextUnits[0] : '';

    const suggestionOwnsSizing = sizing.size_source === 'column'
      && sizing.size_column === column
      && sizing.size_value.trim() === ''
      && sizeKind === kind;

    const userHasExplicitSizing = (
      sizing.size_source !== 'none'
      || sizing.size_value.trim() !== ''
      || sizing.size_column.trim() !== ''
      || sizeKind !== null
    ) && !suggestionOwnsSizing;

    if (userHasExplicitSizing) return;

    if (appliedSuggestionRef.current === marker && nextUnit !== '' && sizing.size_unit !== nextUnit) {
      patchSizing({ size_unit: nextUnit });
      return;
    }
    if (appliedSuggestionRef.current === marker) return;

    const shouldPatch = (
      sizing.size_source !== 'column'
      || sizing.size_column !== column
      || sizing.size_value !== ''
      || sizing.size_unit !== nextUnit
      || sizeKind !== kind
    );

    if (shouldPatch) {
      setSizeKind(kind);
      patchSizing({
        size_source: 'column',
        size_column: column,
        size_value: '',
        size_unit: nextUnit,
      });
    }

    if (shouldConsumeSuggestionMarker(nextUnits)) {
      appliedSuggestionRef.current = marker;
    }
  }, [
    proposal,
    sizeEntryVisible,
    publishedUnits,
    sizeKind,
    sizing.size_source,
    sizing.size_column,
    sizing.size_value,
    sizing.size_unit,
  ]);
};

/**
 * Reconciles the determined unit with the published domain. Covers the cases the click handler
 * cannot: meta arriving after a kind was chosen, and a kind whose list has more than one
 * member, where the user's own selection must stand.
 */
export const useUnitReconcileEffects = ({
  sizeUnits,
  bufferUnits,
  sizing,
  patchSizing,
}: {
  sizeUnits: string[];
  bufferUnits: string[];
  sizing: SizingSpec;
  patchSizing: (patch: Partial<SizingSpec>) => void;
}) => {
  useEffect(() => {
    const determined = sizeUnits.length === 1 ? sizeUnits[0] : '';
    if (sizeUnits.length === 1 && sizing.size_unit !== determined) {
      patchSizing({ size_unit: determined });
    } else if (sizeUnits.length === 0 && sizing.size_unit !== '') {
      patchSizing({ size_unit: '' });
    }
  }, [sizeUnits.join(','), sizing.size_unit]);

  useEffect(() => {
    if (!sizing.buffer_enabled) return;
    if (bufferUnits.length === 1 && sizing.buffer_unit !== bufferUnits[0]) {
      patchSizing({ buffer_unit: bufferUnits[0] });
    }
  }, [sizing.buffer_enabled, bufferUnits.join(','), sizing.buffer_unit]);
};
