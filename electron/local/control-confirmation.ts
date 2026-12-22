const CONTROL_ACTIONS = ['automation.click', 'automation.invoke', 'automation.focus-window', 'automation.select-tab', 'automation.set-value', 'automation.drag-drop', 'automation.key-chord'];

export function isAccessibleControlAction(toolId: string): boolean {
  return CONTROL_ACTIONS.includes(toolId) || ['automation.scroll', 'automation.window-state', 'automation.move-pointer'].includes(toolId);
}

export function accessibleControlConfirmation(toolId: string, input: Record<string, unknown>): string {
  const target = asRecord(input.target);
  const verification = asRecord(input.verification);
  const windowTarget = asRecord(verification?.target);
  const targetName = [target?.name, target?.namePrefix, target?.automationId].find((item): item is string => typeof item === 'string' && item.trim().length > 0)?.trim().slice(0, 120);
  const windowName = typeof windowTarget?.name === 'string' && windowTarget.name.trim() ? windowTarget.name.trim().slice(0, 120) : undefined;
  const applicationContext = [
    windowName,
    typeof windowTarget?.title === 'string' ? windowTarget.title : undefined,
    typeof windowTarget?.process === 'string' ? windowTarget.process : undefined,
    typeof input.application === 'string' ? input.application : undefined,
  ].filter((item): item is string => Boolean(item)).join(' ');
  const action = toolId === 'automation.click' ? 'Click'
    : toolId === 'automation.set-value' ? 'Change the value of'
      : toolId === 'automation.key-chord' ? 'Send a keyboard action to'
        : toolId === 'automation.select-tab' ? 'Select'
          : toolId === 'automation.drag-drop' ? 'Drag from the selected control in'
            : toolId === 'automation.scroll' ? 'Scroll'
              : toolId === 'automation.window-state' ? 'Change the window state of'
                : toolId === 'automation.move-pointer' ? 'Point to'
                  : toolId === 'automation.focus-window' ? 'Focus'
                  : 'Activate';
  const targetDescription = toolId === 'automation.focus-window' && targetName ? `window "${targetName}"` : targetName ? `control "${targetName}"` : 'the selected accessible control';
  const windowDescription = windowName ? ` in "${windowName}"` : '';
  if (/(?:microsoft\s+)?pc\s*manager|pcmanager/i.test(applicationContext)) {
    const managerWindowDescription = windowName ? ` in "${windowName}"` : ' in PC Manager';
    return `PC Manager actions can delete important files. ${action} ${targetDescription}${managerWindowDescription}? Approve this action only. YLW will ask you again before every later PC Manager control action. Requested tool: ${toolId}.`;
  }
  return `${action} ${targetDescription}${windowDescription}? Approve this action only. YLW will ask you again before every later control action. Requested tool: ${toolId}.`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
