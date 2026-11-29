// The version My totals' kept yearly summaries are built with (src/utils/activityTotals.js): a hash of the code that
// counts them, so a deploy that changes how tallies are counted rebuilds the kept years instead of showing totals from
// the old rules. vite.config.js puts it in the app; scripts/rebuildActivityTotals.js uses it for summaries it writes.
// Line endings are normalized so a Windows checkout gives the same version.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ACTIVITY_TOTALS_SOURCES = ['src/utils/lifeEventUtils.js', 'src/utils/activityTotals.js'];

export function activityTotalsVersion() {
  const hash = createHash('sha256');
  for (const file of ACTIVITY_TOTALS_SOURCES) {
    hash.update(file);
    hash.update(readFileSync(join(root, file), 'utf8').replace(/\r\n/g, '\n'));
  }
  return hash.digest('hex').slice(0, 16);
}
