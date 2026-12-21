// SPDX-License-Identifier: Apache-2.0

import type {
  SourceCrsInvalidDetail,
  SourceCrsRequiredDetail,
  UploadError,
} from '../types/results';
import type { GeometrySubject } from './geomSelection';
import type { RequestSubject } from './requestSubject';
import type { CrsChoices, CrsHint, CrsPolicy } from './selectionInputs';

export type CrsRequiredRefusal = {
  kind: 'required';
  choices: string[];
  hint: string | null;
  maxAbsCoordinate: number | null;
  locations: number | null;
};

export type CrsInvalidRefusal = {
  kind: 'invalid';
  choices: string[];
  rejected: string;
};

export type CrsRefusal = CrsRequiredRefusal | CrsInvalidRefusal;

export type SubjectKey = string;

const encodeKeyPart = (value: string): string => `${value.length}:${value}`;
const encodeKeyParts = (parts: readonly string[]): string => parts.map(encodeKeyPart).join('');

export const keyOf = (subject: GeometrySubject): SubjectKey => {
  if (subject.arm === null) {
    return encodeKeyParts(['v1', String(subject.epoch), 'none']);
  }

  if (subject.arm.kind === 'point_pair') {
    return encodeKeyParts([
      'v1',
      String(subject.epoch),
      'point_pair',
      subject.arm.latitude,
      subject.arm.longitude,
    ]);
  }

  return encodeKeyParts(['v1', String(subject.epoch), 'wkt', subject.arm.geometry]);
};

type Unset = { state: 'unset' };
type Offered = { state: 'offered'; choices: string[]; hint: string | null };
type Required = { state: 'required'; choices: string[]; hint: string | null };
type Picked = { state: 'picked'; choices: string[]; hint: string | null; value: string };
type Submitted = { state: 'submitted'; choices: string[]; hint: string | null; value: string };
type Rejected = { state: 'rejected'; choices: string[]; hint: string | null; rejectedValue: string };

export type CrsDeclaration = Unset | Offered | Required | Picked | Submitted | Rejected;
type StoredDeclaration = Exclude<CrsDeclaration, Unset>;

export type SelectionCrsDeclaration = Readonly<Record<SubjectKey, StoredDeclaration>>;

export type SelectionCrsEvent =
  | { type: 'CRS_REFUSED'; refusal: CrsRequiredRefusal; issuedFor: RequestSubject }
  | { type: 'CRS_REJECTED'; refusal: CrsInvalidRefusal; issuedFor: RequestSubject }
  | { type: 'FAILED_OTHER' }
  | { type: 'ACCEPTED' }
  | { type: 'PICKED'; value: string; issuedFor: RequestSubject }
  | { type: 'SUBMITTED' }
  | { type: 'FILE_CHANGED' }
  | {
    type: 'GEOMETRY_SUBJECT_CHANGED';
    subject: GeometrySubject;
    policy: CrsPolicy;
    choices: CrsChoices;
    hint: CrsHint;
  };

export type CrsEvent = SelectionCrsEvent;

export const initialCrsDeclaration: SelectionCrsDeclaration = {};

const UNSET: Unset = { state: 'unset' };

const nonEmptyChoices = (detail: Record<string, unknown> | null): string[] | null => {
  const raw = detail?.choices;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  if (!raw.every((value) => typeof value === 'string')) return null;
  return raw;
};

const requiredRefusal = (
  detail: SourceCrsRequiredDetail | Record<string, unknown> | null,
): CrsRequiredRefusal | null => {
  const choices = nonEmptyChoices(detail as Record<string, unknown> | null);
  if (!choices) return null;

  return {
    kind: 'required',
    choices,
    hint: typeof detail?.hint === 'string' ? detail.hint : null,
    maxAbsCoordinate: typeof detail?.max_abs_coordinate === 'number' ? detail.max_abs_coordinate : null,
    locations: typeof detail?.locations === 'number' ? detail.locations : null,
  };
};

const invalidRefusal = (
  detail: SourceCrsInvalidDetail | Record<string, unknown> | null,
): CrsInvalidRefusal | null => {
  const choices = nonEmptyChoices(detail as Record<string, unknown> | null);
  if (!choices) return null;

  return {
    kind: 'invalid',
    choices,
    rejected: String(detail?.source_crs ?? ''),
  };
};

export const parseSourceCrsError = (err: UploadError): CrsRefusal | null => {
  const detail = (err.detail && typeof err.detail === 'object') ? err.detail : null;

  if (err.code === 'SOURCE_CRS_REQUIRED' || err.code === 'SHAPEFILE_PRJ_MISSING') {
    return requiredRefusal(detail);
  }

  if (err.code === 'SOURCE_CRS_INVALID') {
    return invalidRefusal(detail);
  }

  return null;
};

export const toCrsEvent = (parsed: CrsRefusal | null, issuedFor?: RequestSubject): SelectionCrsEvent => {
  if (!parsed || !issuedFor) return { type: 'FAILED_OTHER' };
  if (parsed.kind === 'required') return { type: 'CRS_REFUSED', refusal: parsed, issuedFor };
  return { type: 'CRS_REJECTED', refusal: parsed, issuedFor };
};

const lookup = (state: SelectionCrsDeclaration, subject: GeometrySubject): CrsDeclaration =>
  state[keyOf(subject)] ?? UNSET;

const setAt = (
  state: SelectionCrsDeclaration,
  subject: GeometrySubject,
  value: StoredDeclaration,
): SelectionCrsDeclaration => ({
  ...state,
  [keyOf(subject)]: value,
});

const clearAt = (state: SelectionCrsDeclaration, subject: GeometrySubject): SelectionCrsDeclaration => {
  const key = keyOf(subject);
  if (!Object.prototype.hasOwnProperty.call(state, key)) return state;
  const next = { ...state };
  delete next[key];
  return next;
};

const mapEntries = (
  state: SelectionCrsDeclaration,
  fn: (entry: StoredDeclaration) => StoredDeclaration,
): SelectionCrsDeclaration => {
  const next: Record<SubjectKey, StoredDeclaration> = {};
  for (const [k, v] of Object.entries(state)) {
    next[k] = fn(v);
  }
  return next;
};

const removeWhere = (
  state: SelectionCrsDeclaration,
  predicate: (entry: StoredDeclaration) => boolean,
): SelectionCrsDeclaration => {
  const next: Record<SubjectKey, StoredDeclaration> = {};
  for (const [k, v] of Object.entries(state)) {
    if (!predicate(v)) next[k] = v;
  }
  return next;
};

const hasChoice = (choices: readonly string[], value: string): boolean => choices.includes(value);

const hintValue = (hint: CrsHint): string | null => (hint.known ? hint.value : null);

type SubjectChanged = Extract<SelectionCrsEvent, { type: 'GEOMETRY_SUBJECT_CHANGED' }>;
type DeclarableEvent = SubjectChanged & { choices: Extract<CrsChoices, { known: true }> };

const keyedFor = (event: DeclarableEvent): StoredDeclaration => {
  if (event.policy.kind === 'required') {
    return {
      state: 'required',
      choices: [...event.choices.values],
      hint: hintValue(event.hint),
    };
  }

  return {
    state: 'offered',
    choices: [...event.choices.values],
    hint: hintValue(event.hint),
  };
};

const answerKeptFor = (
  state: Extract<StoredDeclaration, { value: string }>,
  event: DeclarableEvent,
): StoredDeclaration => {
  if (state.state === 'picked') {
    return {
      state: 'picked',
      choices: [...event.choices.values],
      hint: hintValue(event.hint),
      value: state.value,
    };
  }

  return {
    state: 'submitted',
    choices: [...event.choices.values],
    hint: hintValue(event.hint),
    value: state.value,
  };
};

export const declarationForSubject = (
  state: SelectionCrsDeclaration,
  subject: GeometrySubject,
): CrsDeclaration => lookup(state, subject);

export const hasApplicableDeclaration = (
  state: SelectionCrsDeclaration,
  subject: GeometrySubject,
): boolean => {
  const entry = lookup(state, subject);
  return entry.state === 'picked' || entry.state === 'submitted';
};

export const crsFormValue = (
  state: SelectionCrsDeclaration,
  subject: GeometrySubject,
): string | null => {
  const entry = lookup(state, subject);
  return entry.state === 'picked' || entry.state === 'submitted' ? entry.value : null;
};

export const crsBlocksSubmit = (
  state: SelectionCrsDeclaration,
  subject: GeometrySubject,
  policy: CrsPolicy,
  choices: CrsChoices,
): boolean => {
  const entry = lookup(state, subject);

  if (entry.state === 'required' || entry.state === 'rejected') {
    return true;
  }

  if (policy.kind !== 'required') return false;

  if (entry.state === 'picked' || entry.state === 'submitted') {
    return false;
  }

  return choices.known && choices.values.length > 0;
};

export const crsDeclarationReducer = (
  state: SelectionCrsDeclaration,
  event: SelectionCrsEvent,
): SelectionCrsDeclaration => {
  switch (event.type) {
    case 'FILE_CHANGED':
      return initialCrsDeclaration;

    case 'ACCEPTED':
      return removeWhere(state, (entry) => entry.state === 'submitted');

    case 'FAILED_OTHER':
      return mapEntries(state, (entry) => (
        entry.state === 'submitted'
          ? {
            state: 'picked',
            choices: entry.choices,
            hint: entry.hint,
            value: entry.value,
          }
          : entry
      ));

    case 'CRS_REFUSED':
      return setAt(state, event.issuedFor.issuedFor, {
        state: 'required',
        choices: [...event.refusal.choices],
        hint: event.refusal.hint,
      });

    case 'CRS_REJECTED': {
      const current = lookup(state, event.issuedFor.issuedFor);
      if (current.state !== 'submitted') return state;
      return setAt(state, event.issuedFor.issuedFor, {
        state: 'rejected',
        choices: [...event.refusal.choices],
        hint: current.hint,
        rejectedValue: event.refusal.rejected,
      });
    }

    case 'PICKED': {
      const current = lookup(state, event.issuedFor.issuedFor);
      if (current.state === 'unset') return state;

      const value = event.value.trim();
      if (value === '') {
        return current.state === 'picked'
          ? setAt(state, event.issuedFor.issuedFor, {
            state: 'required',
            choices: current.choices,
            hint: current.hint,
          })
          : state;
      }

      if (
        current.state === 'required'
        || current.state === 'offered'
        || current.state === 'picked'
        || current.state === 'rejected'
      ) {
        if (!hasChoice(current.choices, value)) return state;
        return setAt(state, event.issuedFor.issuedFor, {
          state: 'picked',
          choices: current.choices,
          hint: current.hint,
          value,
        });
      }

      return state;
    }

    case 'SUBMITTED':
      return mapEntries(state, (entry) => (
        entry.state === 'picked'
          ? {
            state: 'submitted',
            choices: entry.choices,
            hint: entry.hint,
            value: entry.value,
          }
          : entry
      ));

    case 'GEOMETRY_SUBJECT_CHANGED': {
      if (event.policy.kind === 'not_applicable') {
        return clearAt(state, event.subject);
      }

      const current = lookup(state, event.subject);

      if (
        event.policy.kind === 'unknown'
        || !event.choices.known
        || event.choices.values.length === 0
      ) {
        if (current.state === 'required' || current.state === 'rejected') {
          return state;
        }
        return clearAt(state, event.subject);
      }

      const declarable: DeclarableEvent = {
        ...event,
        choices: {
          known: true,
          values: event.choices.values,
        },
      };

      if (current.state === 'unset') {
        return setAt(state, event.subject, keyedFor(declarable));
      }

      if (current.state === 'picked' || current.state === 'submitted') {
        if (event.choices.values.includes(current.value)) {
          return setAt(state, event.subject, answerKeptFor(current, declarable));
        }
        return setAt(state, event.subject, keyedFor(declarable));
      }

      if (current.state === 'rejected') {
        return setAt(state, event.subject, {
          state: 'rejected',
          choices: [...event.choices.values],
          hint: hintValue(event.hint),
          rejectedValue: current.rejectedValue,
        });
      }

      return setAt(state, event.subject, keyedFor(declarable));
    }

    default:
      return state;
  }
};
