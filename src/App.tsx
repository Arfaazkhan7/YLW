import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AvatarStage, type AvatarAnimationCommand } from './avatar/AvatarStage';

export default function App() {
  const [settings, setSettings] = useState<YlwSettings | null>(null);
  const [hovered, setHovered] = useState(false);
  const [message, setMessage] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [animationPanelOpen, setAnimationPanelOpen] = useState(false);
  const [animations, setAnimations] = useState<YlwAnimationAsset[]>([]);
  const [animationCommand, setAnimationCommand] = useState<AvatarAnimationCommand | null>(null);
  const [avatarRevision, setAvatarRevision] = useState(0);
  const [walkState, setWalkState] = useState<WalkState>({ phase: 'IDLE', direction: null, sequence: 0 });
  const [avatarPosition, setAvatarPosition] = useState<AvatarOverlayPosition>({ x: 180, y: 262 });
  const visualTest = useMemo(() => new URLSearchParams(window.location.search).get('visualTest'), []);
  const idleAnimationIds = useMemo(() => animations.filter((animation) => animation.category === 'idle').map((animation) => animation.id), [animations]);
  const animationIds = useMemo(() => animations.map((animation) => animation.id), [animations]);
  const drag = useRef<{
    x: number;
    y: number;
    moved: boolean;
    pendingX: number;
    pendingY: number;
    frame: number | null;
  } | null>(null);
  const clearMessage = useRef<number | undefined>();
  const quickActionsRef = useRef<HTMLDivElement>(null);
  const settingsPopoverRef = useRef<HTMLElement>(null);
  const animationPanelRef = useRef<HTMLElement>(null);

  const refreshSettings = useCallback(() => {
    void window.ylw.settings.get().then(setSettings);
  }, []);
  const say = useCallback((text: string) => {
    setMessage(text);
    window.clearTimeout(clearMessage.current);
    clearMessage.current = window.setTimeout(() => setMessage(''), 2600);
  }, []);
  const avatarError = useCallback((error: string) => say(error), [say]);
  const issueAnimation = useCallback((kind: AvatarAnimationCommand['kind'], id?: string, loop = false) => {
    setAnimationCommand((previous) => kind === 'play' && id
      ? { token: (previous?.token ?? 0) + 1, kind, id, loop }
      : { token: (previous?.token ?? 0) + 1, kind } as AvatarAnimationCommand);
  }, []);

  useEffect(() => {
    refreshSettings();
    void window.ylw.animations.list().then(setAnimations).catch(() => say('Animation library could not be read.'));
    const stopSettings = window.ylw.onSettingsChanged(refreshSettings);
    const stopAvatar = window.ylw.onAvatarChanged(() => {
      refreshSettings();
      setAvatarRevision((revision) => revision + 1);
    });
    const stopGreeting = window.ylw.onGreeting((greeting) => {
      say(greeting);
      if (!visualTest) issueAnimation('play', 'greetings/wave.vrma');
    });
    const stopOpenSettings = window.ylw.onOpenSettings(() => setSettingsOpen(true));
    const stopOpenAnimationPanel = window.ylw.onOpenAnimationPanel(() => setAnimationPanelOpen(true));
    const stopWalkState = window.ylw.onWalkState(setWalkState);
    const stopAvatarPosition = window.ylw.onAvatarPosition(setAvatarPosition);
    void window.ylw.window.getWalkState().then(setWalkState);
    void window.ylw.window.getAvatarPosition().then(setAvatarPosition);
    return () => {
      stopSettings();
      stopAvatar();
      stopGreeting();
      stopOpenSettings();
      stopOpenAnimationPanel();
      stopWalkState();
      stopAvatarPosition();
      window.clearTimeout(clearMessage.current);
    };
  }, [issueAnimation, refreshSettings, say, visualTest]);

  useEffect(() => {
    window.ylw.window.setInteractionPaused(settingsOpen || animationPanelOpen);
    return () => window.ylw.window.setInteractionPaused(false);
  }, [animationPanelOpen, settingsOpen]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const regions = [quickActionsRef.current, settingsPopoverRef.current, animationPanelRef.current]
        .filter((element): element is HTMLElement => Boolean(element))
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
        });
      window.ylw.window.setInteractionRegions(regions);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [animationPanelOpen, avatarPosition, hovered, settingsOpen]);

  useEffect(() => {
    if (!settings?.autonomousWalking || !animations.length || hovered || visualTest || walkState.phase !== 'IDLE') return;
    const choices = ['moves/sit-down.vrma', 'reaction/thinking.vrma', 'reaction/nod-yes.vrma'];
    const timer = window.setTimeout(() => {
      issueAnimation('play', choices[Math.floor(Math.random() * choices.length)]);
    }, 48000 + Math.random() * 42000);
    return () => window.clearTimeout(timer);
  }, [animations.length, hovered, issueAnimation, settings?.autonomousWalking, visualTest, walkState.phase]);

  useEffect(() => {
    if (visualTest !== 'stationary-walk' || !animations.length) return;
    issueAnimation('play', 'moves/walk.vrma', true);
  }, [animations.length, issueAnimation, visualTest]);

  const flushDragMovement = (active: NonNullable<typeof drag.current>) => {
    if (active.frame !== null) {
      window.cancelAnimationFrame(active.frame);
      active.frame = null;
    }
    if (active.pendingX || active.pendingY) {
      window.ylw.window.moveBy(active.pendingX, active.pendingY);
      active.pendingX = 0;
      active.pendingY = 0;
    }
  };

  const pointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (settings?.clickThrough) return;
    window.ylw.window.setDragging(true);
    drag.current = { x: event.screenX, y: event.screenY, moved: false, pendingX: 0, pendingY: 0, frame: null };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || settings?.clickThrough) return;
    const dx = event.screenX - active.x;
    const dy = event.screenY - active.y;
    if (Math.abs(dx) + Math.abs(dy) > 0.25) {
      active.moved = true;
      active.x = event.screenX;
      active.y = event.screenY;
      active.pendingX += dx;
      active.pendingY += dy;
      if (active.frame === null) {
        active.frame = window.requestAnimationFrame(() => {
          const pending = drag.current;
          if (!pending) return;
          pending.frame = null;
          if (!pending.pendingX && !pending.pendingY) return;
          window.ylw.window.moveBy(pending.pendingX, pending.pendingY);
          pending.pendingX = 0;
          pending.pendingY = 0;
        });
      }
    }
  };
  const pointerUp = () => {
    const active = drag.current;
    drag.current = null;
    if (active) flushDragMovement(active);
    window.ylw.window.setDragging(false);
    if (active && !active.moved && walkState.phase === 'IDLE') {
      const gestures = ['reaction/clap.vrma', 'greetings/wave.vrma', 'reaction/nod-yes.vrma'];
      issueAnimation('play', gestures[Math.floor(Math.random() * gestures.length)]);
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
  const overlayStyle = {
    '--avatar-x': `${avatarPosition.x}px`,
    '--avatar-y': `${avatarPosition.y}px`,
  } as CSSProperties;
  return (
    <main
      className="companion"
      style={overlayStyle}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={pointerUp}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => {
        setHovered(false);
        const active = drag.current;
        drag.current = null;
        if (active) flushDragMovement(active);
        window.ylw.window.setDragging(false);
      }}
      onContextMenu={(event) => { event.preventDefault(); window.ylw.window.showContextMenu(); }}
    >
      {message && <div className="speech" role="status">{message}</div>}
      <AvatarStage
        avatarUrl={activeAvatarUrl}
        scale={settings.avatarScale}
        hovered={hovered}
        walkState={walkState}
        idleAnimationIds={idleAnimationIds}
        animationIds={animationIds}
        animationCommand={animationCommand}
        onAvatarError={avatarError}
      />
      {!settings.clickThrough && hovered && (
        <div className="quick-actions" ref={quickActionsRef} onPointerDown={(event) => event.stopPropagation()}>
          <button aria-label="Make YLW smaller" onClick={() => changeSize(-0.1)}>−</button>
          <button aria-label="Make YLW larger" onClick={() => changeSize(0.1)}>+</button>
          <button className="more" aria-label="Open YLW menu" onClick={() => window.ylw.window.showContextMenu()}>•••</button>
        </div>
      )}
      {settingsOpen && (
        <section className="settings-popover" ref={settingsPopoverRef} onPointerDown={(event) => event.stopPropagation()} aria-label="YLW settings">
          <div className="settings-heading"><span>YLW</span><button aria-label="Close settings" onClick={() => setSettingsOpen(false)}>×</button></div>
          <label><input type="checkbox" checked={settings.clickThrough} onChange={(event) => updateSettings({ clickThrough: event.target.checked })} /> Click-through mode</label>
          <label><input type="checkbox" checked={settings.autonomousWalking} onChange={(event) => updateSettings({ autonomousWalking: event.target.checked })} /> Autonomous behaviour</label>
          <label><input type="checkbox" checked={settings.startWithWindows} onChange={(event) => updateSettings({ startWithWindows: event.target.checked })} /> Start with Windows</label>
          <div className="settings-row">
            <button onClick={importVrm}>Import VRM</button>
            <button onClick={() => { void window.ylw.avatar.restoreOriginal(); }}>Observer</button>
            <button onClick={() => setAnimationPanelOpen(true)}>Animations</button>
          </div>
          <button className="text-button" onClick={() => { window.ylw.window.setDragging(false); window.ylw.window.hide(); setSettingsOpen(false); }}>Hide YLW</button>
          <p>Use <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Y</kbd> to leave click-through mode.</p>
        </section>
      )}
      {animationPanelOpen && (
        <section className="animation-popover" ref={animationPanelRef} onPointerDown={(event) => event.stopPropagation()} aria-label="Animation test panel">
          <div className="settings-heading"><span>Animation tests</span><button aria-label="Close animation tests" onClick={() => setAnimationPanelOpen(false)}>Ã—</button></div>
          <div className="animation-controls">
            <button onClick={() => issueAnimation('pause')}>Pause / resume</button>
            <button onClick={() => issueAnimation('stop')}>Return to idle</button>
          </div>
          <div className="animation-controls">
            <button onClick={() => window.ylw.window.testWalk('LEFT')}>Walk left</button>
            <button onClick={() => window.ylw.window.testWalk('RIGHT')}>Walk right</button>
          </div>
          <label><input type="checkbox" checked={settings.autonomousWalking} onChange={(event) => updateSettings({ autonomousWalking: event.target.checked })} /> Autonomous behaviour</label>
          <div className="animation-list">
            {(['greetings', 'idle', 'moves', 'reaction', 'dance'] as const).map((category) => {
              const clips = animations.filter((animation) => animation.category === category);
              return clips.length ? <div className="animation-category" key={category}>
                <strong>{category}</strong>
                {clips.map((animation) => <button key={animation.id} onClick={() => issueAnimation('play', animation.id, animation.category === 'idle')}>
                  <span>{animation.name}</span><small>{animation.duration === null ? 'duration unavailable' : `${animation.duration.toFixed(2)} s`}</small>
                </button>)}
              </div> : null;
            })}
          </div>
        </section>
      )}
    </main>
  );
}
