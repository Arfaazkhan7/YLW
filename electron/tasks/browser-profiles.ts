import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export type BrowserId = 'chrome' | 'edge';
export type BrowserProfile = { browser: BrowserId; profileId: string };

const roots: Record<BrowserId, string[]> = {
  chrome: [join('Google', 'Chrome', 'User Data')],
  edge: [join('Microsoft', 'Edge', 'User Data')],
};

/**
 * Lists only Chromium profile directory identifiers. It deliberately does not
 * read Local State, cookies, history, bookmarks, credentials, or profile
 * display names, which could contain sensitive personal information.
 */
export async function discoverBrowserProfiles(localAppData = process.env.LOCALAPPDATA): Promise<BrowserProfile[]> {
  if (!localAppData) return [];
  const results: BrowserProfile[] = [];
  for (const browser of Object.keys(roots) as BrowserId[]) {
    for (const relative of roots[browser]) {
      const root = join(localAppData, relative);
      if (!existsSync(root)) continue;
      try {
        const entries = await readdir(root, { withFileTypes: true });
        for (const entry of entries) {
          if (entry.isDirectory() && isSafeProfileId(entry.name)) results.push({ browser, profileId: entry.name });
        }
      } catch {
        // Profile discovery is advisory. Access-denied and transient browser
        // locks simply make that browser unavailable for this request.
      }
    }
  }
  return results.sort((a, b) => a.browser.localeCompare(b.browser) || a.profileId.localeCompare(b.profileId)).slice(0, 40);
}

export function isSafeProfileId(value: unknown): value is string {
  return typeof value === 'string' && (value === 'Default' || value === 'Guest Profile' || /^Profile [1-9][0-9]{0,2}$/.test(value));
}
