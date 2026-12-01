import assert from 'node:assert/strict';
import test from 'node:test';
import { ledgerFolder } from './productPaths.js';
import { MONTHLY_INHERITED_BASE_FOLDERS } from './monthlySourcePaths.js';
import { RECORD_BASE_TARGETS } from '../server/esopWorkflow/recordBases.js';
import { monthlyRunSourceFolderLabel, monthlyRunSourceFolders } from '../client/monthlyRunPage.js';

/** One typo in this table used to make a valid inherited file invisible in the picker. */
test('the picker and server inheritance use the same folder for every inherited base', () => {
  for (const [sourceKey, domain] of Object.entries(MONTHLY_INHERITED_BASE_FOLDERS)) {
    assert.equal(
      monthlyRunSourceFolderLabel(monthlyRunSourceFolders(sourceKey, '2026-06')[0]),
      ledgerFolder(domain),
      sourceKey,
    );
    const target = RECORD_BASE_TARGETS.find((entry) => entry.monthlySourceKey === sourceKey);
    if (target) assert.equal(target.folder, ledgerFolder(domain), `${sourceKey} server lookup`);
  }
  for (const target of RECORD_BASE_TARGETS) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(MONTHLY_INHERITED_BASE_FOLDERS, target.monthlySourceKey),
      `${target.monthlySourceKey} is missing from the shared picker map`,
    );
  }
});
