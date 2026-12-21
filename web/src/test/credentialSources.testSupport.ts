// SPDX-License-Identifier: Apache-2.0
//
// Idea source: original to LUC Analytics (the payloads the
// Credentials "Details" table renders). One builder per wire shape, so a test states only the fact it is about and
// every other field stays a realistic default. Names only: no builder carries a credential VALUE.

import type {
  CredentialNameSlot,
  CredentialSource,
  CredentialSourceRow,
  CredentialStatus,
  CredentialStatusList,
} from '../types/results';

export const sourceRow = (over: Partial<CredentialSourceRow> & { id: CredentialSource }): CredentialSourceRow => ({
  label_key: `settings.source.${over.id}`,
  writable: over.id === 'store',
  applies: true,
  state: 'not_set',
  detail: null,
  names: [],
  name_slots: [],
  in_use: false,
  can_use: false,
  can_delete: false,
  ...over,
});

export const nameSlot = (over: Partial<CredentialNameSlot> & { slot: string }): CredentialNameSlot => ({
  names: [],
  defaults: [],
  editable: false,
  ...over,
});

export const credential = (over: Partial<CredentialStatus> & { credential: string }): CredentialStatus => ({
  category: 'basemap',
  mode: 'auto',
  pinned_source: null,
  locked_source: null,
  effective_source: 'none',
  resolution: 'ok',
  resolution_token: null,
  skipped: [],
  sources: [],
  origin: 'none',
  store_present: false,
  store_shadowed: false,
  ...over,
});

const ENV_NAMES = ['PLANET_API_KEY'];

/** Planet on Automatic: Environment wins, the encrypted store holds an unused copy (deletable). */
export const planetAuto = credential({
  credential: 'planet',
  effective_source: 'env',
  origin: 'env',
  store_present: true,
  sources: [
    sourceRow({ id: 'env', state: 'set', in_use: true, names: ENV_NAMES }),
    sourceRow({ id: 'docker_secret', state: 'unavailable', detail: 'no_secrets_dir' }),
    sourceRow({
      id: 'credential_manager', applies: false, state: 'unavailable', detail: 'not_applicable',
      name_slots: [nameSlot({ slot: 'single', names: [], defaults: [], editable: true })],
    }),
    sourceRow({ id: 'store', state: 'set', can_use: true, can_delete: true }),
  ],
});

/** AWS pinned to Credential Manager: the store copy is set but not in use. */
export const awsPinned = credential({
  credential: 'dataset_source_s3',
  category: 'dataset_source',
  mode: 'pinned',
  pinned_source: 'credential_manager',
  effective_source: 'credential_manager',
  origin: 'credential_manager',
  store_present: true,
  stored_identifier: 'N1-STORED-KEY-ID',
  sources: [
    sourceRow({ id: 'env', names: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] }),
    sourceRow({ id: 'docker_secret', state: 'unavailable', detail: 'no_secrets_dir' }),
    sourceRow({
      id: 'credential_manager', state: 'set', in_use: true,
      names: ['N1-AWS-ID', 'N1-AWS-SECRET'],
      name_slots: [
        nameSlot({ slot: 'id', names: ['N1-AWS-ID'], defaults: ['AWS_ACCESS_KEY_ID'], editable: true }),
        nameSlot({ slot: 'secret', names: ['N1-AWS-SECRET'], defaults: ['AWS_SECRET_ACCESS_KEY'], editable: true }),
      ],
    }),
    sourceRow({ id: 'store', state: 'set', can_use: true, can_delete: true }),
  ],
});

/** Google locked to Environment by the deployer: no control anywhere, and a stored copy that is not in use. */
export const googleLocked = credential({
  credential: 'google',
  mode: 'locked',
  locked_source: 'env',
  effective_source: 'env',
  origin: 'env',
  store_present: true,
  sources: [
    sourceRow({ id: 'env', state: 'set', in_use: true, names: ['GOOGLE_MAPS_API_KEY'] }),
    sourceRow({ id: 'docker_secret', state: 'unavailable', detail: 'no_secrets_dir' }),
    sourceRow({ id: 'credential_manager', applies: false, state: 'unavailable', detail: 'not_applicable' }),
    sourceRow({ id: 'store', state: 'set', can_delete: true }),
  ],
});

/** CDSE pinned to a Credential Manager read that timed out: blocked, and nothing else is used. */
export const cdseBlocked = credential({
  credential: 'cdse',
  mode: 'pinned',
  pinned_source: 'credential_manager',
  effective_source: 'none',
  resolution: 'blocked',
  resolution_token: 'pinned_source_unreadable',
  sources: [
    sourceRow({ id: 'env' }),
    sourceRow({ id: 'docker_secret', state: 'unavailable', detail: 'no_secrets_dir' }),
    sourceRow({ id: 'credential_manager', state: 'could_not_look', detail: 'timed_out' }),
    sourceRow({ id: 'store', state: 'set', can_use: true, can_delete: true }),
  ],
});

/** Automatic with a skipped higher source: Credential Manager could not answer, the store is used instead. */
export const planetWarning = credential({
  credential: 'planet',
  effective_source: 'store',
  origin: 'store',
  resolution: 'warning',
  store_present: true,
  skipped: [{ source: 'credential_manager', detail: 'timed_out' }],
  sources: [
    sourceRow({ id: 'env' }),
    sourceRow({ id: 'docker_secret', state: 'unavailable', detail: 'no_secrets_dir' }),
    sourceRow({ id: 'credential_manager', state: 'could_not_look', detail: 'timed_out' }),
    sourceRow({ id: 'store', state: 'set', in_use: true }),
  ],
});

/** The whole listing, as GET /api/settings/credentials answers it on a Windows host with a key file. */
export const listing = (credentials: CredentialStatus[]): CredentialStatusList => ({
  master_key: { origin: 'keyfile', path: '/state/secret.key', beside_data: true, os_store_available: true, os_store_detail: null },
  credentials,
});
