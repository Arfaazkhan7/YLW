import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AvatarStage, type AvatarAnimationCommand, type PalmScreenPositions } from './avatar/AvatarStage';

type RoutineStep = 'idle' | 'arms-crossed' | 'sit-down';

const ROUTINE: Record<RoutineStep, { id: string; loop: boolean; next: RoutineStep; holdMs: number }> = {
  idle: { id: 'idle/happy-idle.vrma', loop: true, next: 'arms-crossed', holdMs: 9000 },
  'arms-crossed': { id: 'idle/arms-crossed.vrma', loop: true, next: 'sit-down', holdMs: 11000 },
  'sit-down': { id: 'moves/sit-down.vrma', loop: false, next: 'idle', holdMs: 3000 },
};
const PALM_MENU_ANIMATION = 'Custom/T-pose.vrma';
const CHAT_ANIMATION = 'Custom/chat.vrma';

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
  const [dragEnabled, setDragEnabled] = useState(false);
  const [palmMenuOpen, setPalmMenuOpen] = useState(false);
  const [palmPositions, setPalmPositions] = useState<PalmScreenPositions>({ left: { x: 120, y: 180 }, right: { x: 240, y: 180 } });
  const [chatOpen, setChatOpen] = useState(false);
  const [chatText, setChatText] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [routineStep, setRoutineStep] = useState<RoutineStep>('idle');
  const [routinePauseUntil, setRoutinePauseUntil] = useState(0);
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
  const clickTimer = useRef<number | undefined>();
  const previewAnimationId = useRef<string | null>(null);
  const previewFallbackTimer = useRef<number | undefined>();
  const settingsPopoverRef = useRef<HTMLElement>(null);
  const animationPanelRef = useRef<HTMLElement>(null);
  const chatComposerRef = useRef<HTMLElement>(null);
  const palmChatRef = useRef<HTMLButtonElement>(null);
  const palmOptionsRef = useRef<HTMLButtonElement>(null);
  const lastPalmPositions = useRef<PalmScreenPositions | null>(null);
  const avatarPositionRef = useRef<AvatarOverlayPosition>({ x: 180, y: 262 });
  const avatarPositionRenderTimer = useRef<number | undefined>();
  const liveWalkStateRef = useRef<WalkState>({ phase: 'IDLE', direction: null, sequence: 0 });

  const refreshSettings = useCallback(() => {
    void window.ylw.settings.get().then(setSettings);
  }, []);
  const say = useCallback((text: string) => {
    setMessage(text);
    window.clearTimeout(clearMessage.current);
    clearMessage.current = window.setTimeout(() => setMessage(''), 2600);
  }, []);
  const avatarError = useCallback((error: string) => say(error), [say]);
  // AvatarStage consumes every position update directly through a ref. The
  // surrounding React UI only needs a less frequent snapshot for popovers,
  // speech and chat placement, so following the cursor cannot cause a React
  // render for each movement sample.
  const queueAvatarPositionForUi = useCallback((position: AvatarOverlayPosition, immediate = false) => {
    avatarPositionRef.current = position;
    if (immediate) {
      window.clearTimeout(avatarPositionRenderTimer.current);
      avatarPositionRenderTimer.current = undefined;
      setAvatarPosition(position);
      return;
    }
    if (avatarPositionRenderTimer.current !== undefined) return;
    avatarPositionRenderTimer.current = window.setTimeout(() => {
      avatarPositionRenderTimer.current = undefined;
      setAvatarPosition(avatarPositionRef.current);
    }, 120);
  }, []);
  const queueWalkStateForUi = useCallback((next: WalkState) => {
    const previous = liveWalkStateRef.current;
    liveWalkStateRef.current = next;
    // Heading can update many times per second during a curved walk. The
    // stage receives it through its own direct subscription; the surrounding
    // React UI only needs phase/sequence changes for interaction guards.
    if (previous.phase !== next.phase || previous.sequence !== next.sequence) setWalkState(next);
  }, []);
  const issueAnimation = useCallback((kind: AvatarAnimationCommand['kind'], id?: string, loop = false) => {
    setAnimationCommand((previous) => kind === 'play' && id
      ? { token: (previous?.token ?? 0) + 1, kind, id, loop }
      : { token: (previous?.token ?? 0) + 1, kind } as AvatarAnimationCommand);
  }, []);
  const animationDurationMs = useCallback((id: string, fallbackSeconds = 3) => {
    const duration = animations.find((animation) => animation.id === id)?.duration;
    return Math.max(900, Math.round((duration ?? fallbackSeconds) * 1000));
  }, [animations]);
  const finishAnimationPreview = useCallback((id: string) => {
    if (previewAnimationId.current !== id) return;
    previewAnimationId.current = null;
    window.clearTimeout(previewFallbackTimer.current);
    previewFallbackTimer.current = undefined;
    setRoutinePauseUntil(0);
    setAnimationPanelOpen(false);
    setSettingsOpen(true);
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
      if (!visualTest) {
        setRoutinePauseUntil(Date.now() + 4000);
        issueAnimation('play', 'greetings/wave.vrma');
      }
    });
    const stopOpenSettings = window.ylw.onOpenSettings(() => {
      setAnimationPanelOpen(false);
      setSettingsOpen(true);
    });
    const stopOpenAnimationPanel = window.ylw.onOpenAnimationPanel(() => {
      setSettingsOpen(false);
      setAnimationPanelOpen(true);
    });
    const stopWalkState = window.ylw.onWalkState(queueWalkStateForUi);
    const stopAvatarPosition = window.ylw.onAvatarPosition(queueAvatarPositionForUi);
    void window.ylw.window.getWalkState().then((state) => {
      liveWalkStateRef.current = state;
      setWalkState(state);
    });
    void window.ylw.window.getAvatarPosition().then((position) => queueAvatarPositionForUi(position, true));
    return () => {
      stopSettings();
      stopAvatar();
      stopGreeting();
      stopOpenSettings();
      stopOpenAnimationPanel();
      stopWalkState();
      stopAvatarPosition();
      window.clearTimeout(clearMessage.current);
      window.clearTimeout(clickTimer.current);
      window.clearTimeout(previewFallbackTimer.current);
      window.clearTimeout(avatarPositionRenderTimer.current);
    };
  }, [issueAnimation, queueAvatarPositionForUi, queueWalkStateForUi, refreshSettings, say, visualTest]);

  useEffect(() => {
    window.ylw.window.setInteractionPaused(settingsOpen || animationPanelOpen || chatOpen || palmMenuOpen);
    return () => window.ylw.window.setInteractionPaused(false);
  }, [animationPanelOpen, chatOpen, palmMenuOpen, settingsOpen]);

  useEffect(() => {
    window.ylw.window.captureOutsideClicks(palmMenuOpen);
    return () => window.ylw.window.captureOutsideClicks(false);
  }, [palmMenuOpen]);

  useEffect(() => {
    const dismissTransientUi = () => {
      setChatOpen(false);
      setIsTyping(false);
      setPalmMenuOpen(false);
      setSettingsOpen(false);
      setAnimationPanelOpen(false);
      setDragEnabled(false);
    };
    window.addEventListener('blur', dismissTransientUi);
    return () => window.removeEventListener('blur', dismissTransientUi);
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const regions = [settingsPopoverRef.current, animationPanelRef.current, chatComposerRef.current, palmChatRef.current, palmOptionsRef.current]
        .filter((element): element is HTMLElement => Boolean(element))
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
        });
      window.ylw.window.setInteractionRegions(regions);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [animationPanelOpen, avatarPosition, chatOpen, palmMenuOpen, palmPositions, settingsOpen]);

  // The companion always stays at its current desktop position. This routine
  // uses only downloaded VRMA clips: idle, held crossed arms, then sit-down.
  useEffect(() => {
    const blocked = !settings?.autonomousWalking
      || settings.mouseFollow
      || !animations.length
      || settingsOpen
      || animationPanelOpen
      || chatOpen
      || palmMenuOpen
      || Boolean(visualTest)
      || walkState.phase !== 'IDLE';
    if (blocked) return;

    const now = Date.now();
    if (routinePauseUntil > now) {
      const timer = window.setTimeout(() => setRoutinePauseUntil(0), routinePauseUntil - now);
      return () => window.clearTimeout(timer);
    }

    const step = ROUTINE[routineStep];
    issueAnimation('play', step.id, step.loop);
    const holdMs = routineStep === 'sit-down'
      ? animationDurationMs(step.id, 3) + 1200
      : step.holdMs;
    const timer = window.setTimeout(() => setRoutineStep(step.next), holdMs);
    return () => window.clearTimeout(timer);
  }, [animationDurationMs, animationPanelOpen, animations.length, chatOpen, issueAnimation, palmMenuOpen, routinePauseUntil, routineStep, settings?.autonomousWalking, settings?.mouseFollow, settingsOpen, visualTest, walkState.phase]);

  useEffect(() => {
    if (visualTest !== 'stationary-walk' || !animations.length) return;
    issueAnimation('play', 'moves/walk.vrma', true);
  }, [animations.length, issueAnimation, visualTest]);

  useEffect(() => {
    if (visualTest !== 'typing-look') return;
    setChatOpen(true);
    setChatText('Checking the typing gaze');
    setIsTyping(true);
  }, [visualTest]);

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
    if (dragEnabled) window.ylw.window.setDragging(true);
    drag.current = { x: event.screenX, y: event.screenY, moved: false, pendingX: 0, pendingY: 0, frame: null };
    if (dragEnabled) event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || settings?.clickThrough || !dragEnabled) return;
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
  const pointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    drag.current = null;
    if (active) flushDragMovement(active);
    window.ylw.window.setDragging(false);
    if (active?.moved && dragEnabled) {
      setDragEnabled(false);
      say('YLW moved.');
      return;
    }
    if (active && dragEnabled) {
      setDragEnabled(false);
      say('Drag mode cancelled.');
      return;
    }
    if (palmMenuOpen) {
      // The T-pose overlay temporarily receives the entire desktop click so
      // any click outside a palm button can safely dismiss it.
      setPalmMenuOpen(false);
      lastPalmPositions.current = null;
      setRoutinePauseUntil(0);
      setRoutineStep('idle');
      issueAnimation('stop');
      return;
    }
    if (active && !active.moved && walkState.phase === 'IDLE') {
      if (event.detail >= 2) {
        window.clearTimeout(clickTimer.current);
        clickTimer.current = undefined;
        setChatOpen(false);
        setIsTyping(false);
        setPalmMenuOpen(false);
        setAnimationPanelOpen(false);
        setSettingsOpen(true);
      } else {
        window.clearTimeout(clickTimer.current);
        clickTimer.current = window.setTimeout(() => {
          clickTimer.current = undefined;
          setChatOpen(false);
          setIsTyping(false);
          setSettingsOpen(false);
          setAnimationPanelOpen(false);
          setRoutinePauseUntil(Date.now() + 120000);
          setPalmMenuOpen(true);
          issueAnimation('play', PALM_MENU_ANIMATION, true);
        }, 420);
      }
    }
  };
  const pointerCancel = () => {
    const active = drag.current;
    drag.current = null;
    if (active) flushDragMovement(active);
    window.ylw.window.setDragging(false);
    setDragEnabled(false);
  };

  const updateSettings = (patch: Partial<Pick<YlwSettings, 'clickThrough' | 'autonomousWalking' | 'mouseFollow' | 'mouseFollowSpeed' | 'mouseFollowDistance' | 'avatarScale' | 'startWithWindows'>>) => {
    void window.ylw.settings.update(patch).then(setSettings);
  };
  const previewAnimation = (animation: YlwAnimationAsset) => {
    const duration = animationDurationMs(animation.id, 3);
    previewAnimationId.current = animation.id;
    window.clearTimeout(previewFallbackTimer.current);
    // The mixer emits the normal completion path below. This fallback only
    // protects the controls if a third-party clip omits a finish event.
    previewFallbackTimer.current = window.setTimeout(() => finishAnimationPreview(animation.id), duration + 900);
    setRoutinePauseUntil(Date.now() + duration + 5000);
    setSettingsOpen(false);
    setAnimationPanelOpen(false);
    issueAnimation('play', animation.id, false);
  };
  const returnToIdle = () => {
    previewAnimationId.current = null;
    window.clearTimeout(previewFallbackTimer.current);
    previewFallbackTimer.current = undefined;
    setRoutinePauseUntil(0);
    setRoutineStep('idle');
    issueAnimation('stop');
  };
  const openChatFromPalm = () => {
    setPalmMenuOpen(false);
    lastPalmPositions.current = null;
    setSettingsOpen(false);
    setAnimationPanelOpen(false);
    issueAnimation('stop');
    say('Hii Buddy...');
    setChatOpen(true);
  };
  const openOptionsFromPalm = () => {
    setPalmMenuOpen(false);
    lastPalmPositions.current = null;
    setChatOpen(false);
    setIsTyping(false);
    setAnimationPanelOpen(false);
    issueAnimation('stop');
    setSettingsOpen(true);
  };
  const updatePalmPositions = useCallback((next: PalmScreenPositions) => {
    const previous = lastPalmPositions.current;
    if (previous
      && Math.abs(previous.left.x - next.left.x) < 1
      && Math.abs(previous.left.y - next.left.y) < 1
      && Math.abs(previous.right.x - next.right.x) < 1
      && Math.abs(previous.right.y - next.right.y) < 1) return;
    lastPalmPositions.current = next;
    setPalmPositions(next);
  }, []);
  const stopPanelPointer = (event: React.PointerEvent<HTMLElement>) => event.stopPropagation();

  if (!settings) return null;
  const activeAvatarUrl = `ylw-avatar://active?avatar=${settings.avatarKind}&revision=${avatarRevision}`;
  const overlayStyle = {
    '--avatar-x': `${avatarPosition.x}px`,
    '--avatar-y': `${avatarPosition.y}px`,
  } as CSSProperties;
  return (
    <main
      className={`companion${dragEnabled ? ' drag-enabled' : ''}`}
      style={overlayStyle}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={pointerCancel}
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
        onAnimationFinished={finishAnimationPreview}
        lookDown={isTyping}
        showPalmControls={palmMenuOpen}
        onPalmPositions={updatePalmPositions}
      />
      {palmMenuOpen && (
        <section
          className="palm-actions"
          style={{ '--left-palm-x': `${palmPositions.left.x}px`, '--left-palm-y': `${palmPositions.left.y}px`, '--right-palm-x': `${palmPositions.right.x}px`, '--right-palm-y': `${palmPositions.right.y}px` } as CSSProperties}
          onPointerDown={stopPanelPointer}
          onPointerMove={stopPanelPointer}
          onPointerUp={stopPanelPointer}
          aria-label="YLW palm choices"
        >
          <button className="palm-action palm-action-chat" ref={palmChatRef} onClick={openChatFromPalm}>Chat</button>
          <button className="palm-action palm-action-options" ref={palmOptionsRef} onClick={openOptionsFromPalm}>YLW options</button>
        </section>
      )}
      {settingsOpen && (
        <section className="settings-popover" ref={settingsPopoverRef} onPointerDown={stopPanelPointer} onPointerMove={stopPanelPointer} onPointerUp={stopPanelPointer} aria-label="YLW options and settings">
          <div className="settings-heading"><span>YLW options</span><button aria-label="Close options" onClick={() => setSettingsOpen(false)}>×</button></div>
          <label><input type="checkbox" checked={settings.clickThrough} onChange={(event) => updateSettings({ clickThrough: event.target.checked })} /> Click-through</label>
          <label><input type="checkbox" checked={settings.autonomousWalking} onChange={(event) => updateSettings({ autonomousWalking: event.target.checked })} /> Idle routine</label>
          <label><input type="checkbox" checked={settings.mouseFollow} onChange={(event) => updateSettings({ mouseFollow: event.target.checked })} /> Follow mouse cursor</label>
          <label className="follow-range">Walk speed <input type="range" min="45" max="180" step="5" value={settings.mouseFollowSpeed} onChange={(event) => updateSettings({ mouseFollowSpeed: Number(event.target.value) })} /><span>{settings.mouseFollowSpeed}</span></label>
          <label className="follow-range">Follow distance <input type="range" min="90" max="260" step="5" value={settings.mouseFollowDistance} onChange={(event) => updateSettings({ mouseFollowDistance: Number(event.target.value) })} /><span>{settings.mouseFollowDistance}</span></label>
          <label><input type="checkbox" checked={settings.startWithWindows} onChange={(event) => updateSettings({ startWithWindows: event.target.checked })} /> Start with Windows</label>
          <div className="settings-row">
            <button onClick={() => { setSettingsOpen(false); setAnimationPanelOpen(true); }}>Animations</button>
            <button onClick={() => { setSettingsOpen(false); setChatOpen(false); setDragEnabled(true); say('Drag YLW to a new spot.'); }}>Drag YLW</button>
            <button className="hide-button" onClick={() => { window.ylw.window.setDragging(false); window.ylw.window.hide(); setSettingsOpen(false); }}>Hide YLW</button>
          </div>
          <p><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Y</kbd> restores clicks, or hides/shows YLW.</p>
        </section>
      )}
      {animationPanelOpen && (
        <section className="animation-popover" ref={animationPanelRef} onPointerDown={stopPanelPointer} onPointerMove={stopPanelPointer} onPointerUp={stopPanelPointer} aria-label="YLW animation panel">
          <div className="settings-heading"><span>Animations ({animations.length})</span><button aria-label="Close animations" onClick={() => setAnimationPanelOpen(false)}>×</button></div>
          <div className="animation-controls">
            <button onClick={() => { setRoutinePauseUntil(Date.now() + 15000); issueAnimation('pause'); }}>Pause / resume</button>
            <button onClick={returnToIdle}>Return to idle</button>
          </div>
          <label><input type="checkbox" checked={settings.autonomousWalking} onChange={(event) => updateSettings({ autonomousWalking: event.target.checked })} /> Idle routine (stays in place)</label>
          <div className="animation-list">
            {(['greetings', 'idle', 'moves', 'reaction', 'dance', 'custom'] as const).map((category) => {
              const clips = animations.filter((animation) => animation.category === category);
              return clips.length ? <div className="animation-category" key={category}>
                <strong>{category}</strong>
                {clips.map((animation) => <button key={animation.id} onClick={() => previewAnimation(animation)}>
                  <span>{animation.name}</span>
                </button>)}
              </div> : null;
            })}
          </div>
        </section>
      )}
      {chatOpen && (
        <section className="chat-composer" ref={chatComposerRef} onPointerDown={stopPanelPointer} onPointerMove={stopPanelPointer} onPointerUp={stopPanelPointer} aria-label="Tell YLW what you need">
          <input
            autoFocus
            value={chatText}
            onChange={(event) => setChatText(event.target.value)}
            onFocus={() => {
              setIsTyping(true);
              // Keep the supplied looping chat animation active for both a
              // mouse click into the field and normal keyboard entry.
              setRoutinePauseUntil(Date.now() + 120000);
              issueAnimation('play', CHAT_ANIMATION, true);
            }}
            onBlur={() => {
              setIsTyping(false);
              setRoutinePauseUntil(0);
              setRoutineStep('idle');
              issueAnimation('stop');
            }}
            placeholder="Tell YLW what you need..."
            aria-label="Message for YLW"
          />
        </section>
      )}
    </main>
  );
}
