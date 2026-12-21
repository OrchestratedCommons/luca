// SPDX-License-Identifier: Apache-2.0
// The active-template pointer is one per group; the Post key is today's key.
import { beforeEach, describe, expect, it } from 'vitest';
import { clearActiveMapKeyTemplate, getActiveMapKeyTemplate, getActiveMapKeyTemplateSnapshot, setActiveMapKeyTemplate } from './prefs';
import { resolveTemporalSeed } from '../components/MapView.hooks';

beforeEach(() => localStorage.clear());

describe('pointer per group', () => {
  it('an EF pointer write leaves the Post pointer and snapshot unchanged', () => {
    setActiveMapKeyTemplate({ name: 'post.mpky', lossYears: [2021] });
    const before = getActiveMapKeyTemplateSnapshot();
    setActiveMapKeyTemplate({ name: 'ef.mpky' }, 'ef');
    expect(getActiveMapKeyTemplate()).toEqual({ name: 'post.mpky', lossYears: [2021] });
    expect(getActiveMapKeyTemplateSnapshot()).toEqual(before);
    expect(getActiveMapKeyTemplateSnapshot('ef')?.name).toBe('ef.mpky');
    expect(localStorage.getItem('lucanalytics.activeMapKeyTemplate')).toContain('post.mpky');
    expect(localStorage.getItem('lucanalytics.activeMapKeyTemplate.ef')).toContain('ef.mpky');
    clearActiveMapKeyTemplate('ef');
    expect(getActiveMapKeyTemplate('ef')).toBeNull();
    expect(getActiveMapKeyTemplate('post2020_alerts')?.name).toBe('post.mpky');
  });

  it('the Post temporal seed ignores an EF pointer', () => {
    setActiveMapKeyTemplate({ name: 'ef.mpky', lossYears: [2019] }, 'ef');
    expect(resolveTemporalSeed([2022], null, null).effectiveSeedYears).toEqual([2022]);
  });
});
