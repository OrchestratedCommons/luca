// SPDX-License-Identifier: Apache-2.0
//
// Fake credentials for tests, built at run time.
//
// The repository must contain no key-shaped literal: no string that starts with the AWS access-key-id prefix or the
// Google API-key prefix, and no AWS documentation example secret. Secret scanners would flag such a literal even
// when it is obviously fake. This module spells the prefixes from code points, so the prefixes never appear in any
// source file, and every test that needs a realistic credential calls one of the functions below. The same
// functions exist in Python as tests/fakekeys.py and give the same values for the same tag.
//
// Used by the vitest tests under web/src and by the plain-node end-to-end suites under tests/e2e.

import { createHash } from 'node:crypto';

/** AWS access-key-id prefix, spelled from code points. */
export const AWS_KEY_ID_PREFIX = String.fromCharCode(65, 75, 73, 65);
/** Google API-key prefix, spelled from code points. */
export const GOOGLE_KEY_PREFIX = String.fromCharCode(65, 73, 122, 97);

const UPPER_DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const BASE64ISH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/+';
const GOOGLE_BODY = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

// AWS's published documentation secret is also banned as a literal; it is split here for the same reason.
const AWS_DOC_SECRET =
  String.fromCharCode(119, 74, 97, 108, 114, 88) + 'UtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';

/**
 * Characters of `alphabet`, deterministic in (kind, tag).
 * @param {string} kind
 * @param {string} tag
 * @param {number} length
 * @param {string} alphabet
 * @returns {string}
 */
function stream(kind, tag, length, alphabet) {
  let out = '';
  let counter = 0;
  while (out.length < length) {
    const block = createHash('sha256').update(`${kind}:${tag}:${counter}`).digest();
    for (const b of block) out += alphabet[b % alphabet.length];
    counter += 1;
  }
  return out.slice(0, length);
}

/**
 * Patterns for the shapes the repository's scanners look for.
 * @returns {{awsKeyId: RegExp, googleKey: RegExp}}
 */
export function keyPatterns() {
  return {
    awsKeyId: new RegExp(`(?<![A-Z0-9])(?:${AWS_KEY_ID_PREFIX}|ASIA)[0-9A-Z]{16}(?![A-Z0-9])`),
    googleKey: new RegExp(`${GOOGLE_KEY_PREFIX}[0-9A-Za-z_\\-]{35}`),
  };
}

/**
 * AWS access key id shape: the AWS prefix plus 16 uppercase alphanumerics.
 * @param {string} [tag]
 * @returns {string}
 */
export function awsAccessKeyId(tag = 'A') {
  return AWS_KEY_ID_PREFIX + stream('aws-id', tag, 16, UPPER_DIGITS);
}

/**
 * AWS secret access key shape: 40 base64-alphabet characters, always mixed case.
 * @param {string} [tag]
 * @returns {string}
 */
export function awsSecretAccessKey(tag = 'A') {
  return 'Aa' + stream('aws-secret', tag, 38, BASE64ISH);
}

/**
 * Google API key shape: the Google prefix plus 35 characters.
 * @param {string} [tag]
 * @returns {string}
 */
export function googleApiKey(tag = 'A') {
  return GOOGLE_KEY_PREFIX + stream('google', tag, 35, GOOGLE_BODY);
}

/**
 * The access key id AWS publishes in its documentation (non-functional).
 * @returns {string}
 */
export function awsDocExampleAccessKeyId() {
  return AWS_KEY_ID_PREFIX + 'IOSFODNN7EXAMPLE';
}

/**
 * The secret access key AWS publishes in its documentation (non-functional).
 * @returns {string}
 */
export function awsDocExampleSecretAccessKey() {
  return AWS_DOC_SECRET;
}
