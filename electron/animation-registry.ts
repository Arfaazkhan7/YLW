import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const ANIMATION_CATEGORIES = ['dance', 'greetings', 'idle', 'moves', 'reaction', 'custom'] as const;
export type AnimationCategory = typeof ANIMATION_CATEGORIES[number];

export interface AnimationAsset {
  /** Stable, package-relative lookup key. Never expose a local filesystem path to the renderer. */
  id: string;
  category: AnimationCategory;
  name: string;
  duration: number | null;
  formatVersion: string | null;
}

export interface AnimationAssetIssue {
  path: string;
  message: string;
}

export interface AnimationRegistry {
  animations: AnimationAsset[];
  issues: AnimationAssetIssue[];
  getPath(id: string): string | undefined;
}

interface ParsedGlb {
  json: Record<string, unknown>;
}

/**
 * A small, dependency-free inventory for packaged VRMA files. It validates the
 * glTF container and VRMC_vrm_animation extension before the renderer sees an
 * entry, so the test panel cannot try to play an arbitrary or broken asset.
 */
export function createAnimationRegistry(root: string): AnimationRegistry {
  const animations: AnimationAsset[] = [];
  const issues: AnimationAssetIssue[] = [];
  const paths = new Map<string, string>();

  for (const category of ANIMATION_CATEGORIES) {
    // The supplied library uses an uppercase `Custom` directory. Keep the
    // public category stable while preserving its original on-disk filename.
    const directoryName = category === 'custom' ? 'Custom' : category;
    const directory = join(root, directoryName);
    if (!existsSync(directory)) {
      issues.push({ path: directoryName, message: 'Category directory is missing.' });
      continue;
    }
    for (const filePath of walk(directory)) {
      if (!filePath.toLowerCase().endsWith('.vrma')) continue;
      const assetPath = relative(root, filePath).split(sep).join('/');
      try {
        const parsed = parseGlb(filePath);
        const extensions = asRecord(parsed.json.extensions);
        const vrmAnimation = extensions && asRecord(extensions.VRMC_vrm_animation);
        if (!vrmAnimation) throw new Error('Missing required VRMC_vrm_animation extension.');
        const duration = getAnimationDuration(parsed.json);
        const id = assetPath;
        animations.push({
          id,
          category,
          name: prettifyName(assetPath.slice(assetPath.indexOf('/') + 1).replace(/\.vrma$/i, '')),
          duration,
          formatVersion: typeof vrmAnimation.specVersion === 'string' ? vrmAnimation.specVersion : null,
        });
        paths.set(id, filePath);
      } catch (error) {
        issues.push({
          path: assetPath,
          message: error instanceof Error ? error.message : 'Could not inspect this VRMA file.',
        });
      }
    }
  }

  animations.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  return { animations, issues, getPath: (id) => paths.get(id) };
}

export function inspectVrm(filePath: string): { version: '0.x' | '1.0'; name: string | null } {
  const parsed = parseGlb(filePath);
  const extensions = asRecord(parsed.json.extensions);
  const meta = asRecord(extensions?.VRMC_vrm) ?? asRecord(extensions?.VRM);
  if (!meta) throw new Error('Missing VRM extension (VRMC_vrm or VRM).');
  const version: '0.x' | '1.0' = extensions?.VRMC_vrm ? '1.0' : '0.x';
  const asset = asRecord(parsed.json.asset);
  return { version, name: typeof meta.name === 'string' ? meta.name : typeof asset?.generator === 'string' ? asset.generator : null };
}

function walk(directory: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const child = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(child));
    else if (entry.isFile()) files.push(child);
  }
  return files;
}

function parseGlb(filePath: string): ParsedGlb {
  const stat = statSync(filePath);
  if (!stat.isFile() || stat.size < 20) throw new Error('File is too small to be a binary glTF asset.');
  const data = readFileSync(filePath);
  if (data.subarray(0, 4).toString('ascii') !== 'glTF') throw new Error('Not a binary glTF file.');
  if (data.readUInt32LE(4) !== 2) throw new Error('Only glTF 2.0 VRMA files are supported.');
  const jsonLength = data.readUInt32LE(12);
  const jsonType = data.readUInt32LE(16);
  if (jsonType !== 0x4e4f534a || jsonLength > data.length - 20) throw new Error('The GLB JSON chunk is invalid.');
  try {
    return { json: JSON.parse(data.subarray(20, 20 + jsonLength).toString('utf8')) as Record<string, unknown> };
  } catch {
    throw new Error('The GLB JSON chunk is unreadable.');
  }
}

function getAnimationDuration(json: Record<string, unknown>): number | null {
  const animations = Array.isArray(json.animations) ? json.animations : [];
  const accessors = Array.isArray(json.accessors) ? json.accessors : [];
  let duration = 0;
  let found = false;
  for (const animation of animations) {
    const samplers = asRecord(animation)?.samplers;
    if (!Array.isArray(samplers)) continue;
    for (const sampler of samplers) {
      const index = asRecord(sampler)?.input;
      const accessor = typeof index === 'number' ? asRecord(accessors[index]) : undefined;
      const maximum = accessor?.max;
      if (Array.isArray(maximum) && typeof maximum[0] === 'number' && Number.isFinite(maximum[0])) {
        duration = Math.max(duration, maximum[0]);
        found = true;
      }
    }
  }
  return found ? Math.round(duration * 1000) / 1000 : null;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function prettifyName(value: string): string {
  return value.replace(/[-_]+/g, ' ').replace(/\b\w/g, (character) => character.toUpperCase());
}
