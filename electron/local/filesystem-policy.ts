import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export type FileOperation = 'search' | 'read' | 'create' | 'copy' | 'delete';
export type FilePolicyResult = { allowed: boolean; canonicalPath?: string; reason: string };

/** Path-only policy; it never enumerates, reads, writes, or deletes files. */
export class RestrictedFilesystemPolicy {
  evaluate(candidate: unknown, approvedRoots: unknown, operation: FileOperation): FilePolicyResult {
    if (typeof candidate !== 'string' || !candidate.trim() || candidate.length > 1_024) return { allowed: false, reason: 'A valid path is required.' };
    if (!Array.isArray(approvedRoots) || !approvedRoots.length) return { allowed: false, reason: 'No approved directories are configured.' };
    const input = resolve(candidate);
    if (!isAbsolute(input) || isProtected(input)) return { allowed: false, reason: 'System and protected directories are not allowed.' };
    const canonical = canonicalPath(input);
    if (!canonical) return { allowed: false, reason: 'Path canonicalization failed or a symlink/junction was detected.' };
    const roots = approvedRoots.filter((root): root is string => typeof root === 'string').map(canonicalPath).filter((root): root is string => Boolean(root));
    if (!roots.some((root) => inside(root, canonical))) return { allowed: false, reason: 'Path is outside the approved directories.' };
    if (operation === 'delete' && (!existsSync(canonical) || roots.includes(canonical))) return { allowed: false, reason: 'Only existing items below an approved root may be moved to the recycle bin.' };
    return { allowed: true, canonicalPath: canonical, reason: 'Path is inside an approved directory.' };
  }
}

function canonicalPath(value: string): string | undefined {
  try {
    const existing = existsSync(value) ? value : nearestExistingParent(value);
    if (!existing) return undefined;
    const stat = lstatSync(existing);
    if (stat.isSymbolicLink()) return undefined;
    const resolved = realpathSync.native(existing);
    return existsSync(value) ? resolved : resolve(resolved, relative(existing, value));
  } catch { return undefined; }
}
function nearestExistingParent(value: string): string | undefined { let cursor = value; while (!existsSync(cursor)) { const parent = dirname(cursor); if (parent === cursor) return undefined; cursor = parent; } return cursor; }
function inside(root: string, target: string): boolean { const delta = relative(root, target); return delta === '' || (!delta.startsWith(`..${sep}`) && delta !== '..' && !isAbsolute(delta)); }
function isProtected(value: string): boolean { const normal = value.toLowerCase(); return ['c:\\windows', 'c:\\program files', 'c:\\program files (x86)', 'c:\\programdata', 'c:\\users\\public'].some((root) => normal === root || normal.startsWith(`${root}\\`)); }
