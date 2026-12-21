// SPDX-License-Identifier: Apache-2.0
//
// The copy-paste commands under an install script link in the Downloads dialog: the one-line command and, in a
// closed "Verify first" section, the download that shows the SHA-256 value and the run command.

import React from 'react';
import { useTranslation } from 'react-i18next';
import type { ScriptPlatform } from '../api/help';
import { installCommands } from '../lib/installCommands';

const HelpInstallCommand: React.FC<{ platform: ScriptPlatform; url: string }> = ({ platform, url }) => {
  const { t } = useTranslation('help');
  const cmds = installCommands(platform, url);
  if (!cmds) return null;
  return (
    <div className="help-install-cmd">
      <p>{t('downloads.scriptRun')}</p>
      <pre><code data-testid={`help-script-run-${platform}`}>{cmds.run}</code></pre>
      <details>
        <summary>{t('downloads.scriptVerify')}</summary>
        <p>{t('downloads.scriptVerifyIntro')}</p>
        <pre><code data-testid={`help-script-verify-${platform}`}>{cmds.verify[0]}</code></pre>
        <pre><code data-testid={`help-script-verify-run-${platform}`}>{cmds.verify[1]}</code></pre>
      </details>
    </div>
  );
};

export default HelpInstallCommand;
