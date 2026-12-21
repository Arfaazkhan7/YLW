export type VideoControlRecord = Record<string, unknown>;
export type VideoTargetSelection =
  | { status: 'selected'; control: VideoControlRecord }
  | { status: 'missing' }
  | { status: 'ambiguous'; count: number };

/** Select only a current, enabled, visible YouTube title link from UIA data. */
export function selectVideoTarget(
  controls: readonly VideoControlRecord[],
  mode: 'first' | 'title-prefix',
  titlePrefix = '',
): VideoTargetSelection {
  const prefix = titlePrefix.trim().toLocaleLowerCase();
  const candidates = controls.filter((control) => {
    const automationId = String(control.automationId ?? control.AutomationId ?? '');
    const controlType = String(control.controlType ?? control.ControlType ?? '').split('.').pop()?.toLocaleLowerCase();
    const name = String(control.name ?? control.Name ?? '').trim();
    return automationId === 'video-title'
      && controlType === 'hyperlink'
      && name.length > 0
      && (control.visible ?? control.Visible) === true
      && (control.enabled ?? control.Enabled) === true
      && (mode === 'first' || (prefix.length > 0 && name.toLocaleLowerCase().startsWith(prefix)));
  });
  if (!candidates.length) return { status: 'missing' };
  if (mode === 'first') return { status: 'selected', control: candidates[0] };
  return candidates.length === 1
    ? { status: 'selected', control: candidates[0] }
    : { status: 'ambiguous', count: candidates.length };
}
