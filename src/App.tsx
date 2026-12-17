import { useCallback, useEffect, useRef, useState } from 'react';
import { AvatarStage } from './avatar/AvatarStage';

export default function App() {
  const [settings, setSettings] = useState<YlwSettings | null>(null);
  const [hovered, setHovered] = useState(false);
  const [reaction, setReaction] = useState(0);
  const [message, setMessage] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [avatarRevision, setAvatarRevision] = useState(0);
  const [walkState, setWalkState] = useState<WalkState>({ phase: 'IDLE', direction: null, sequence: 0 });
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const clearMessage = useRef<number | undefined>();

  const refreshSettings = useCallback(() => {
    void window.ylw.settings.get().then(setSettings);
  }, []);
  const say = useCallback((text: string) => {
    setMessage(text);
    window.clearTimeout(clearMessage.current);
    clearMessage.current = window.setTimeout(() => setMessage(''), 2600);
  }, []);
  const avatarError = useCallback((error: string) => say(error), [say]);

  useEffect(() => {
    refreshSettings();
    const stopSettings = window.ylw.onSettingsChanged(refreshSettings);
    const stopAvatar = window.ylw.onAvatarChanged(() => {
      refreshSettings();
      setAvatarRevision((revision) => revision + 1);
    });
    const stopGreeting = window.ylw.onGreeting(say);
    const stopOpenSettings = window.ylw.onOpenSettings(() => setSettingsOpen(true));
    const stopWalkState = window.ylw.onWalkState(setWalkState);
    void window.ylw.window.getWalkState().then(setWalkState);
    return () => {
      stopSettings();
      stopAvatar();
      stopGreeting();
      stopOpenSettings();
      stopWalkState();
      window.clearTimeout(clearMessage.current);
    };
  }, [refreshSettings, say]);

  useEffect(() => {
    window.ylw.window.setDragging(settingsOpen);
    return () => window.ylw.window.setDragging(false);
  }, [settingsOpen]);

  const pointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (settings?.clickThrough) return;
    window.ylw.window.setDragging(true);
    drag.current = { x: event.screenX, y: event.screenY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || settings?.clickThrough) return;
    const dx = event.screenX - active.x;
    const dy = event.screenY - active.y;
    if (Math.abs(dx) + Math.abs(dy) > 1) {
      active.moved = true;
      window.ylw.window.moveBy(dx, dy);
      active.x = event.screenX;
      active.y = event.screenY;
    }
  };
  const pointerUp = () => {
    const active = drag.current;
    drag.current = null;
    window.ylw.window.setDragging(false);
    if (active && !active.moved) {
      setReaction((count) => count + 1);
      say('Hi! ✦');
    }
  };

  const changeSize = (delta: number) => {
    if (!settings) return;
    void window.ylw.settings.update({ avatarScale: settings.avatarScale + delta }).then(setSettings);
  };
  const updateSettings = (patch: Partial<Pick<YlwSettings, 'clickThrough' | 'autonomousWalking' | 'avatarScale' | 'startWithWindows'>>) => {
    void window.ylw.settings.update(patch).then(setSettings);
  };
  const importVrm = () => {
    void window.ylw.avatar.import().then((result) => {
      if (result.error) say(result.error);
      if (result.ok) say('New avatar is ready!');
    });
  };

  if (!settings) return null;
  // Both bundled and user-imported selections resolve through the same explicit
  // VRM protocol. There is no automatic procedural/avatar-image fallback.
  const activeAvatarUrl = `ylw-avatar://active?avatar=${settings.avatarKind}&revision=${avatarRevision}`;
  return (
    <main
      className="companion"
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={pointerUp}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => { setHovered(false); drag.current = null; window.ylw.window.setDragging(false); }}
      onContextMenu={(event) => { event.preventDefault(); window.ylw.window.showContextMenu(); }}
    >
      {message && <div className="speech" role="status">{message}</div>}
      <AvatarStage
        avatarUrl={activeAvatarUrl}
        scale={settings.avatarScale}
        hovered={hovered}
        reaction={reaction}
        walkState={walkState}
        onAvatarError={avatarError}
      />
      {!settings.clickThrough && hovered && (
        <div className="quick-actions" onPointerDown={(event) => event.stopPropagation()}>
          <button aria-label="Make YLW smaller" onClick={() => changeSize(-0.1)}>−</button>
          <button aria-label="Make YLW larger" onClick={() => changeSize(0.1)}>+</button>
          <button className="more" aria-label="Open YLW menu" onClick={() => window.ylw.window.showContextMenu()}>•••</button>
        </div>
      )}
      {settingsOpen && (
        <section className="settings-popover" onPointerDown={(event) => event.stopPropagation()} aria-label="YLW settings">
          <div className="settings-heading"><span>YLW</span><button aria-label="Close settings" onClick={() => setSettingsOpen(false)}>×</button></div>
          <label><input type="checkbox" checked={settings.clickThrough} onChange={(event) => updateSettings({ clickThrough: event.target.checked })} /> Click-through mode</label>
          <label><input type="checkbox" checked={settings.autonomousWalking} onChange={(event) => updateSettings({ autonomousWalking: event.target.checked })} /> Autonomous walking</label>
          <label><input type="checkbox" checked={settings.startWithWindows} onChange={(event) => updateSettings({ startWithWindows: event.target.checked })} /> Start with Windows</label>
          <div className="settings-row">
            <button onClick={importVrm}>Import VRM</button>
            <button onClick={() => { void window.ylw.avatar.restoreOriginal(); }}>Bundled YLW</button>
          </div>
          <button className="text-button" onClick={() => { window.ylw.window.setDragging(false); window.ylw.window.hide(); setSettingsOpen(false); }}>Hide YLW</button>
          <p>Use <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Y</kbd> to leave click-through mode.</p>
        </section>
      )}
    </main>
  );
}
