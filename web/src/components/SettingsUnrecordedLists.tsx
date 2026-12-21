// SPDX-License-Identifier: Apache-2.0
//
// The "Version not recorded" line: over three names it folds to a one-line toggle.

import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { VizListRef } from '../types/results';
import { plainInt, tOptions } from './SettingsVersionGroup';
import SettingsInfoChip from './SettingsInfoChip';

const MAX_NAMES = 3;

interface Props {
  gid: string;
  name: string;
  lists: VizListRef[];
  openChip: string | null;
  onChip: (id: string) => void;
}

const SettingsUnrecordedLists: React.FC<Props> = ({ gid, name, lists, openChip, onChip }) => {
  const { t } = useTranslation('common');
  const [open, setOpen] = useState(false);
  const folded = lists.length > MAX_NAMES && !open;
  const namesId = `unrecorded-names-${gid}`;
  return (
    <p className="settings-status" data-testid={`local-unrecorded-${gid}`}>
      {folded ? (
        <span id={namesId}>{t('settings.localData.listsUnrecordedFold', tOptions({ count: plainInt(lists.length) }))}</span>
      ) : (
        <span id={namesId}>{t('settings.localData.listsUnrecorded', { names: lists.map((l) => `'${l.name}'`).join(', ') })}</span>
      )}
      {lists.length > MAX_NAMES ? (
        <button
          type="button"
          className="settings-version-toggle"
          aria-expanded={open}
          aria-controls={namesId}
          data-testid={`local-unrecorded-toggle-${gid}`}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? t('settings.localData.listsUnrecordedHide') : t('settings.localData.listsUnrecordedShow')}
        </button>
      ) : null}
      <SettingsInfoChip
        id={`unrecorded-${gid}`}
        idPrefix="local"
        ariaLabel={t('settings.chipAbout', { field: name })}
        text={t('settings.localData.chipUnrecorded')}
        open={openChip === `unrecorded-${gid}`}
        onToggle={() => onChip(`unrecorded-${gid}`)}
      />
    </p>
  );
};

export default SettingsUnrecordedLists;
