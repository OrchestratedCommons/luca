// SPDX-License-Identifier: Apache-2.0

import type { GeometrySubject } from './geomSelection';

const ISSUED: unique symbol = Symbol('issued');

export interface RequestSubject {
  readonly issuedFor: GeometrySubject;
  readonly [ISSUED]: true;
}

const mint = (issuedFor: GeometrySubject): RequestSubject =>
  ({ issuedFor, [ISSUED]: true } as RequestSubject);

export const issueSubject = (issuedFor: GeometrySubject): RequestSubject => mint(issuedFor);

export type Issued<T> = { readonly request: RequestSubject; readonly outcome: T };

export const issueWithSubject = async <T>(
  subjectAtIssue: GeometrySubject,
  run: () => Promise<T>,
): Promise<Issued<{ ok: T } | { err: unknown }>> => {
  const request = mint(subjectAtIssue);
  try {
    return { request, outcome: { ok: await run() } };
  } catch (err) {
    return { request, outcome: { err } };
  }
};
