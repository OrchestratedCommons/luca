// SPDX-License-Identifier: Apache-2.0
//
// The About and Downloads dialogs of the "?" menu. Both read GET /api/help (the version, the build commit, the
// license, the contact address and the download links); a download link the server does not have shows a
// "not configured" note in place of the link. The modal behavior is SettingsDialog's (focus, Tab trap, Esc).

import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getHelpInfo, type HelpArch, type HelpInfo, type ScriptPlatform } from '../api/help';
import SettingsDialog from './SettingsDialog';
import HelpInstallCommand from './HelpInstallCommand';

type DialogProps = { onClose: () => void };

function useHelpInfo(): { info: HelpInfo | null; failed: boolean } {
  const [info, setInfo] = useState<HelpInfo | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    getHelpInfo()
      .then((i) => { if (live) setInfo(i); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);
  return { info, failed };
}

const HelpDialogFrame: React.FC<DialogProps & { id: string; title: string; children: React.ReactNode }> = ({ id, title, onClose, children }) => {
  const { t } = useTranslation('help');
  const headingRef = useRef<HTMLHeadingElement>(null);
  return (
    <SettingsDialog
      labelledBy={`${id}-title`}
      testId={id}
      onClose={onClose}
      headingRef={headingRef}
      className="help-dialog"
      backdropClassName="help-backdrop"
    >
      <h2 id={`${id}-title`} ref={headingRef} tabIndex={-1}>{title}</h2>
      {children}
      <div className="help-dialog-actions">
        <button type="button" onClick={onClose}>{t('dialog.close')}</button>
      </div>
    </SettingsDialog>
  );
};

export const AboutDialog: React.FC<DialogProps> = ({ onClose }) => {
  const { t } = useTranslation('help');
  const { info, failed } = useHelpInfo();
  const app = t('common:nav.brand');
  return (
    <HelpDialogFrame id="help-about" title={t('about.title', { app })} onClose={onClose}>
      {failed && <p role="alert">{t('about.loadFailed')}</p>}
      {!info && !failed && <p>{t('common:state.loading')}</p>}
      {info && (
        <>
          <p className="help-about-name">
            <strong>{app}</strong>
            {info.beta && <span className="help-beta-badge" data-testid="help-beta">{t('about.beta')}</span>}
          </p>
          <p className="help-about-wri-note" data-testid="help-wri-note">{t('about.wriNote')}</p>
          <dl className="help-facts">
            <dt>{t('about.version')}</dt>
            <dd data-testid="help-version">{info.version}</dd>
            <dt>{t('about.build')}</dt>
            <dd data-testid="help-build">{info.build_commit === 'unknown' ? t('about.commitUnknown') : info.build_commit}</dd>
            <dt>{t('about.license')}</dt>
            <dd data-testid="help-license">{info.license}</dd>
            <dt>{t('about.contact')}</dt>
            <dd><a href={`mailto:${info.contact_email}`}>{info.contact_email}</a></dd>
          </dl>
          <h3>{t('about.legalHeading')}</h3>
          <ul className="help-legal-links">
            {info.legal.map((name) => (
              <li key={name}>
                <Link to={`/legal/${name}`} onClick={onClose}>{t(`about.legal.${name}`, { defaultValue: name })}</Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </HelpDialogFrame>
  );
};

// The rows of the Downloads dialog: the label key and the image build each one links to. Two rows share amd64:
// Docker Desktop on an Intel Mac runs the same linux/amd64 image as Windows and Linux.
const DOWNLOAD_ROWS: { key: string; arch: HelpArch }[] = [
  { key: 'downloads.amd64Win', arch: 'amd64' },
  { key: 'downloads.arm64', arch: 'arm64' },
  { key: 'downloads.amd64Mac', arch: 'amd64' },
];

// The install scripts: one per platform; each detects the build (amd64 or arm64) itself.
const SCRIPT_ROWS: { key: string; platform: ScriptPlatform; file: string }[] = [
  { key: 'downloads.scriptWindows', platform: 'windows', file: 'install-luca.ps1' },
  { key: 'downloads.scriptMacLinux', platform: 'mac_linux', file: 'install-luca.sh' },
];

export const DownloadsDialog: React.FC<DialogProps> = ({ onClose }) => {
  const { t } = useTranslation('help');
  const { info, failed } = useHelpInfo();
  return (
    <HelpDialogFrame id="help-downloads" title={t('downloads.title')} onClose={onClose}>
      <p>{t('downloads.intro')}</p>
      {failed && <p role="alert">{t('downloads.loadFailed')}</p>}
      {!info && !failed && <p>{t('common:state.loading')}</p>}
      {info && (
        <ul className="help-download-list">
          {DOWNLOAD_ROWS.map(({ key, arch }) => {
            const link = info.downloads[arch];
            return (
              <li key={key} data-testid={`help-download-${key.split('.')[1]}`}>
                <span className="help-download-label">{t(key)}</span>
                {link?.url ? (
                  <span className="help-download-links">
                    <a href={link.url} target="_blank" rel="noopener noreferrer">{t('downloads.download')}</a>
                    {link.checksum_url && (
                      <a href={link.checksum_url} target="_blank" rel="noopener noreferrer">{t('downloads.checksum')}</a>
                    )}
                  </span>
                ) : (
                  <span className="help-download-missing">{t('downloads.notConfigured')}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <h3>{t('downloads.scriptsTitle')}</h3>
      <p>{t('downloads.scriptsIntro')}</p>
      {info && (
        <ul className="help-download-list">
          {SCRIPT_ROWS.map(({ key, platform, file }) => {
            const url = info.install_scripts?.[platform];
            return (
              <li key={platform} data-testid={`help-script-${platform}`}>
                <span className="help-download-label">{t(key)}</span>
                {url ? (
                  <>
                    <span className="help-download-links">
                      <a href={url} target="_blank" rel="noopener noreferrer">{t('downloads.scriptDownload', { file })}</a>
                    </span>
                    <HelpInstallCommand platform={platform} url={url} />
                  </>
                ) : (
                  <span className="help-download-missing">{t('downloads.scriptInFolder', { file })}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p>
        <Link to="/guide/01-install-and-start" onClick={onClose}>{t('downloads.howTo')}</Link>
      </p>
    </HelpDialogFrame>
  );
};
