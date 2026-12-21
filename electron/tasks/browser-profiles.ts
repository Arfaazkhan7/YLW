import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export type BrowserId = 'chrome' | 'edge';
export type BrowserProfile = { browser: BrowserId; profileId: string; displayName?: string };

const roots: Record<BrowserId, string[]> = {
  chrome: [join('Google', 'Chrome', 'User Data')],
  edge: [join('Microsoft', 'Edge', 'User Data')],
};

/** Reads only Chromium's profile directory/display-name index from Local State.
 * It never reads profile contents, history, cookies, credentials, or passwords.
 */
export async function discoverBrowserProfiles(localAppData = process.env.LOCALAPPDATA, rootOverrides?: Partial<Record<BrowserId, string>>): Promise<BrowserProfile[]> {
  if (!localAppData && !rootOverrides) return [];
  const results: BrowserProfile[] = [];
  for (const browser of Object.keys(roots) as BrowserId[]) {
    for (const relative of roots[browser]) {
      const root = rootOverrides?.[browser] ?? (localAppData ? join(localAppData, relative) : '');
      if (!root) continue;
      if (!existsSync(root)) continue;
      try {
        let info: Record<string, { name?: unknown }> = {};
        try {
          const state = JSON.parse(await readFile(join(root, 'Local State'), 'utf8')) as { profile?: { info_cache?: unknown } };
          if (state.profile?.info_cache && typeof state.profile.info_cache === 'object' && !Array.isArray(state.profile.info_cache)) info = state.profile.info_cache as Record<string, { name?: unknown }>;
        } catch { /* A missing or temporarily locked index still permits directory-only discovery. */ }
        const entries = await readdir(root, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory()) {
            const metadata = info[entry.name];
            if (!isSafeProfileId(entry.name) && !metadata) continue;
            const displayName = metadata && typeof metadata.name === 'string' && metadata.name.trim() ? metadata.name.trim().slice(0, 120) : undefined;
            results.push({ browser, profileId: entry.name, ...(displayName ? { displayName } : {}) });
          }
        }
        if (!results.some((profile) => profile.browser === browser && profile.profileId === 'Guest Profile')) results.push({ browser, profileId: 'Guest Profile', displayName: 'Guest' });
      } catch {
        // Profile discovery is advisory. Access-denied and transient browser
        // locks simply make that browser unavailable for this request.
      }
    }
  }
  return results.sort((a, b) => a.browser.localeCompare(b.browser) || (a.displayName ?? a.profileId).localeCompare(b.displayName ?? b.profileId) || a.profileId.localeCompare(b.profileId));
}

export function isSafeProfileId(value: unknown): value is string {
  return typeof value === 'string' && (value === 'Default' || value === 'Guest Profile' || /^Profile [1-9][0-9]{0,4}$/.test(value));
}

export function matchBrowserProfiles(profiles: BrowserProfile[], requested: string): BrowserProfile[] {
  const wanted = normalizeProfileName(requested);
  if (!wanted) return [];
  const exact = profiles.filter((profile) => [profile.displayName, profile.profileId].some((name) => name && normalizeProfileName(name) === wanted));
  if (exact.length) return exact;
  const candidates = profiles.flatMap((profile) => [profile.displayName, profile.profileId].filter((name): name is string => Boolean(name)).map((name) => ({ profile, name: normalizeProfileName(name) })));
  const maximumDistance = wanted.length >= 10 ? 2 : wanted.length >= 5 ? 1 : 0;
  if (!maximumDistance) return [];
  const close = candidates.map((item) => ({ ...item, distance: editDistance(wanted, item.name) })).filter((item) => item.distance <= maximumDistance);
  if (!close.length) return [];
  const best = Math.min(...close.map((item) => item.distance));
  return [...new Map(close.filter((item) => item.distance === best).map((item) => [item.profile.profileId, item.profile])).values()];
}

function normalizeProfileName(value: string): string { return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }
function editDistance(left: string, right: string): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    let diagonal = previous[0]; previous[0] = row;
    for (let column = 1; column <= right.length; column += 1) {
      const above = previous[column];
      previous[column] = Math.min(previous[column] + 1, previous[column - 1] + 1, diagonal + (left[row - 1] === right[column - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return previous[right.length];
}
