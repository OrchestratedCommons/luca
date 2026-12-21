// SPDX-License-Identifier: Apache-2.0
export const AWS_KEY_ID_PREFIX: string;
export const GOOGLE_KEY_PREFIX: string;
export function keyPatterns(): { awsKeyId: RegExp; googleKey: RegExp };
export function awsAccessKeyId(tag?: string): string;
export function awsSecretAccessKey(tag?: string): string;
export function googleApiKey(tag?: string): string;
export function awsDocExampleAccessKeyId(): string;
export function awsDocExampleSecretAccessKey(): string;
