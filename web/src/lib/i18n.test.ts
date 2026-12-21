// SPDX-License-Identifier: Apache-2.0

import { describe, it, expect, vi } from 'vitest';
import i18n, { resources, supportedLngs } from './i18n';

describe('i18n init', () => {
  it('initializes with en and returns known English values', () => {
    expect(i18n.isInitialized).toBe(true);
    expect(i18n.language).toBe('en');
    expect(i18n.t('nav.lists', { ns: 'common' })).toBe('Lists');
    expect(i18n.t('key.title', { ns: 'map' })).toBe('Map key');
    expect(i18n.t('surface.tooLarge.narrowAreaDetail', { ns: 'map' })).toBe('— analyze a smaller sub-area.');
    expect(i18n.t('view.gridLoading', { ns: 'map' })).toBe('Loading map grid…');
    // One date for a basemap, labelled 'Imagery as of' at every granularity.
    expect(i18n.t('picker.label', { ns: 'map' })).toBe('Imagery as of');
  });

  it('auto-discovers supported locales from locale files (S10: en+es+pt+fr+id)', () => {
    expect([...supportedLngs].sort()).toEqual(['en', 'es', 'fr', 'id', 'pt']);
  });

  it('assembles resources from eager JSON glob modules without default wrappers', () => {
    const commonNs = (resources as any).en.common;
    const mapNs = (resources as any).en.map;

    expect(commonNs.nav.lists).toBe('Lists');
    expect(mapNs.key.title).toBe('Map key');

    // If glob modules were not unwrapped, these would be under `.default`.
    expect(commonNs.default).toBeUndefined();
    expect(mapNs.default).toBeUndefined();
  });

  it('auto-discovers the lists namespace and loads its resources', () => {
    expect(i18n.t('table.title', { ns: 'lists' })).toBe('Location Lists');
    expect(i18n.t('drawer.title', { ns: 'lists' })).toBe('Location Details');
    expect(i18n.t('upload.createTitle', { ns: 'lists' })).toBe('Create a new list');
  });

  it('map.filters gains the two loss-year keys', () => {
    expect(i18n.t('filters.lossStartYear', { ns: 'map' })).toBe('Loss start year');
    expect(i18n.t('filters.lossEndYear', { ns: 'map' })).toBe('Loss end year');
  });

  it('surfaces missing keys (not blank) and warns in dev mode', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const missing = i18n.t('definitely.absent.key', { ns: 'common' });

    expect(missing).toBeTruthy();
    expect(missing).not.toBe('');
    expect(missing).not.toBeNull();
    expect(String(missing)).toContain('definitely.absent.key');
    expect(warnSpy).toHaveBeenCalledWith('[i18n] missing key: common:definitely.absent.key');

    warnSpy.mockRestore();
  });

  it('restores persisted language on module load when localStorage is seeded', async () => {
    localStorage.setItem('lucanalytics.language', 'es');

    vi.resetModules();
    const fresh = await import('./i18n');

    expect(fresh.default.language).toBe('es');
    expect(fresh.getLocale()).toBe('es');

    await fresh.default.changeLanguage('en');
  });
});

describe('the rail fit button names what it fits', () => {
  it('en rail.zoomToFit reads Zoom to location(s), and every locale has left the old area wording', async () => {
    const i18n = (await import('./i18n')).default;
    expect(i18n.t('rail.zoomToFit', { ns: 'map', lng: 'en' })).toBe('Zoom to location(s)');
    for (const lng of ['es', 'fr', 'id', 'pt']) {
      const v = i18n.t('rail.zoomToFit', { ns: 'map', lng });
      expect(v, lng).not.toBe('Zoom to location(s)');
      expect(v, lng).not.toMatch(/área seleccionada|zone sélectionnée|area yang dipilih|área selecionada/);
    }
  });
});
