import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { AvatarStage, type AvatarAnimationCommand, type PalmScreenPositions } from './avatar/AvatarStage';
import { LocalSpeechController } from './voice/LocalSpeechController';
import { PushToTalkRecorder } from './voice/PushToTalkRecorder';

type RoutineStep = 'idle' | 'arms-crossed' | 'sit-down';
type SpatialReachCue = { actionId: string; targetPoint: { x: number; y: number } };
type ChatMessage = { id: string; role: 'user' | 'assistant'; text: string; response?: YlwAiResponse; taskId?: string; choices?: Array<{ id: string; label: string; description?: string }>; awaitingClarification?: boolean };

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
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [pendingTaskId, setPendingTaskId] = useState<string | null>(null);
  const [chatBusy, setChatBusy] = useState(false);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [privacyDashboardOpen, setPrivacyDashboardOpen] = useState(false);
  const [localActivity, setLocalActivity] = useState<YlwActivityRecord[]>([]);
  const [aiStatus, setAiStatus] = useState<YlwAiStatus | null>(null);
  const [aiNotice, setAiNotice] = useState('');
  const [memoryItems, setMemoryItems] = useState<YlwMemoryItem[]>([]);
  const [memoryDraft, setMemoryDraft] = useState('');
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [memoryVisible, setMemoryVisible] = useState(false);
  const [geminiKey, setGeminiKey] = useState('');
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [recognizerNotice, setRecognizerNotice] = useState('');
  const [modelDownloadProgress, setModelDownloadProgress] = useState<{ received: number; total: number } | null>(null);
  const [listening, setListening] = useState(false);
  const [taskReaction, setTaskReaction] = useState<'success' | 'problem' | null>(null);
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [microphoneId, setMicrophoneId] = useState('');
  const [inputLevel, setInputLevel] = useState(0);
  const [recognitionLanguage, setRecognitionLanguage] = useState<'auto' | 'en' | 'ta'>('en');
  const [routineStep, setRoutineStep] = useState<RoutineStep>('idle');
  const [routinePauseUntil, setRoutinePauseUntil] = useState(0);
  const [spatialReachCue, setSpatialReachCue] = useState<SpatialReachCue | null>(null);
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
  const chatInputRowRef = useRef<HTMLDivElement>(null);
  const aiSettingsRef = useRef<HTMLElement>(null);
  const privacyDashboardRef = useRef<HTMLElement>(null);
  const palmChatRef = useRef<HTMLButtonElement>(null);
  const palmOptionsRef = useRef<HTMLButtonElement>(null);
  const lastPalmPositions = useRef<PalmScreenPositions | null>(null);
  const avatarPositionRef = useRef<AvatarOverlayPosition>({ x: 180, y: 262 });
  const avatarPositionRenderTimer = useRef<number | undefined>();
  const liveWalkStateRef = useRef<WalkState>({ phase: 'IDLE', direction: null, sequence: 0 });
  const activeChatRequest = useRef<string | null>(null);
  const activeLocalTask = useRef<string | null>(null);
  const speechRef = useRef<LocalSpeechController | null>(null);
  const settingsRef = useRef<YlwSettings | null>(null);
  const lastMediaCommentAt = useRef(0);
  settingsRef.current = settings;
  const recorderRef = useRef<PushToTalkRecorder | null>(null);

  if (!speechRef.current) speechRef.current = new LocalSpeechController(() => ({ enabled: settingsRef.current?.speechEnabled ?? false, muted: settingsRef.current?.speechMuted ?? true, rate: settingsRef.current?.speechRate ?? 1, volume: settingsRef.current?.speechVolume ?? 0.85, voiceUri: settingsRef.current?.speechVoiceUri }));

  const refreshSettings = useCallback(() => {
    void window.ylw.settings.get().then(setSettings);
  }, []);
  const say = useCallback((text: string) => {
    setMessage(text);
    window.clearTimeout(clearMessage.current);
    clearMessage.current = window.setTimeout(() => setMessage(''), 2600);
  }, []);
  const avatarError = useCallback((error: string) => say(error), [say]);
  const refreshAiStatus = useCallback(() => {
    void window.ylw.ai.getStatus().then(setAiStatus).catch(() => setAiNotice('AI status is unavailable.'));
  }, []);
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
  const finishAvatarAnimation = useCallback((id: string) => {
    finishAnimationPreview(id);
  }, [finishAnimationPreview]);
  const finishSpatialReach = useCallback((actionId: string, reached: boolean) => {
    setRoutinePauseUntil(Date.now() + 12_000);
    window.ylw.spatial.gestureComplete(actionId, reached);
  }, []);

  useEffect(() => {
    refreshSettings();
    refreshAiStatus();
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
    const stopSpatial = window.ylw.spatial.onState((state) => {
      if (state.phase === 'REACH_OR_GESTURE' && state.taskId) {
        setRoutinePauseUntil(Date.now() + 12_000);
        if (!state.targetPoint) {
          setSpatialReachCue(null);
          window.ylw.spatial.gestureComplete(state.taskId, false);
          return;
        }
        setSpatialReachCue({ actionId: state.taskId, targetPoint: state.targetPoint });
        return;
      }
      if (state.phase !== 'EXECUTE_APPROVED_ACTION') {
        setSpatialReachCue(null);
        setRoutinePauseUntil(Date.now() + 500);
      }
      if (state.phase === 'EXECUTE_APPROVED_ACTION' && state.message.startsWith('Automation Mode selected.')) {
        setSpatialReachCue(null);
        setRoutinePauseUntil(Date.now() + 12000);
        issueAnimation('play', CHAT_ANIMATION, true);
        return;
      }
      if (state.phase === 'CANCELLED') {
        setSpatialReachCue(null);
        return;
      }
    });
    const stopAiStream = window.ylw.ai.onStream((event) => {
      if (event.id !== activeChatRequest.current || !event.delta) return;
      setChatMessages((previous) => previous.map((message) => message.id === event.id && message.role === 'assistant'
        ? { ...message, text: message.text + event.delta }
        : message));
    });
    const stopTaskEvents = window.ylw.tasks.onEvent((event) => {
      if (event.type === 'task-failed' || event.type === 'task-cancelled') say(event.message);
    });
    const stopPushToTalk = window.ylw.voice.onPushToTalk(() => { void toggleListening(); });
    const stopModelDownload = window.ylw.voice.onModelDownloadProgress((value) => setModelDownloadProgress(value));
    const stopReminder = window.ylw.reminders.onDelivered((value) => {
      const announcement = `${value.missed ? 'Missed reminder' : 'Reminder'}: ${value.title}`;
      say(announcement);
      if (!settingsRef.current?.quietMode) speechRef.current?.speak(announcement, 1);
    });
    const stopMedia = window.ylw.media.onChanged((event) => {
      const currentSettings = settingsRef.current;
      if (!currentSettings?.mediaAwarenessEnabled || !currentSettings.watchTogetherEnabled || currentSettings.quietMode || currentSettings.focusModeEnabled || !currentSettings.autonomousBehaviourEnabled || activeChatRequest.current || activeLocalTask.current) return;
      const cooldown = currentSettings.interactionFrequency === 'low' ? 20 : currentSettings.interactionFrequency === 'high' ? 5 : 10;
      if (Date.now() - lastMediaCommentAt.current < cooldown * 60_000) return;
      lastMediaCommentAt.current = Date.now();
      const announcement = event.kind === 'started' ? event.title ? `Enjoy ${event.title}!` : 'Enjoy the music!'
        : event.kind === 'stopped' ? 'Media paused.'
          : event.title ? `Now playing: ${event.title}` : '';
      if (announcement) { say(announcement); speechRef.current?.speak(announcement, 0); }
    });
    const stopContext = window.ylw.companion.onContext((event) => {
      if (!settingsRef.current?.activeWindowAwarenessEnabled || settingsRef.current.quietMode || settingsRef.current.focusModeEnabled) return;
      if (!settingsRef.current.autonomousBehaviourEnabled || activeChatRequest.current || activeLocalTask.current) return;
      const announcement = event.kind === 'break-suggestion'
        ? `You've been active for about ${event.activeMinutes} minutes. Want to take a short break?`
        : event.kind === 'welcome-back'
          ? welcomeBackMessage(settingsRef.current?.humourFrequency ?? 'normal')
          : `${event.application} is open. Let me know if you need a hand.`;
      say(announcement);
      if (!settingsRef.current?.quietMode) speechRef.current?.speak(announcement, 0);
    });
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
      stopSpatial();
      stopAiStream();
      stopTaskEvents();
      stopPushToTalk();
      stopModelDownload();
      stopReminder();
      stopMedia();
      stopContext();
      window.clearTimeout(clearMessage.current);
      window.clearTimeout(clickTimer.current);
      window.clearTimeout(previewFallbackTimer.current);
      window.clearTimeout(avatarPositionRenderTimer.current);
    };
  }, [queueAvatarPositionForUi, queueWalkStateForUi, refreshAiStatus, refreshSettings, say]);

  useEffect(() => {
    if (typeof speechSynthesis === 'undefined') return;
    const refreshVoices = () => setVoices(speechSynthesis.getVoices());
    refreshVoices(); speechSynthesis.addEventListener('voiceschanged', refreshVoices);
    return () => speechSynthesis.removeEventListener('voiceschanged', refreshVoices);
  }, []);

  useEffect(() => {
    window.ylw.window.setInteractionPaused(settingsOpen || animationPanelOpen || chatOpen || palmMenuOpen || aiSettingsOpen || privacyDashboardOpen);
    return () => window.ylw.window.setInteractionPaused(false);
  }, [aiSettingsOpen, animationPanelOpen, chatOpen, palmMenuOpen, privacyDashboardOpen, settingsOpen]);

  useEffect(() => {
    window.ylw.window.captureOutsideClicks(palmMenuOpen);
    return () => window.ylw.window.captureOutsideClicks(false);
  }, [palmMenuOpen]);

  useEffect(() => {
    const dismissTransientUi = () => {
      // Native permission dialogs blur the overlay while a chat task is still
      // running. Keep the chat surface available across focus changes as well;
      // its input regions are click-through everywhere outside the composer.
      setIsTyping(false);
      setPalmMenuOpen(false);
      setSettingsOpen(false);
      setAnimationPanelOpen(false);
      setAiSettingsOpen(false);
      setPrivacyDashboardOpen(false);
      setDragEnabled(false);
    };
    window.addEventListener('blur', dismissTransientUi);
    return () => window.removeEventListener('blur', dismissTransientUi);
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const regions = [settingsPopoverRef.current, animationPanelRef.current, chatComposerRef.current, chatInputRowRef.current, aiSettingsRef.current, privacyDashboardRef.current, palmChatRef.current, palmOptionsRef.current]
        .filter((element): element is HTMLElement => Boolean(element))
        .map((element) => {
          const rect = element.getBoundingClientRect();
          return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
        });
      window.ylw.window.setInteractionRegions(regions);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [aiSettingsOpen, animationPanelOpen, avatarPosition, chatBusy, chatMessages, chatOpen, listening, palmMenuOpen, palmPositions, privacyDashboardOpen, settingsOpen]);

  // The companion always stays at its current desktop position. This routine
  // uses only downloaded VRMA clips: idle, held crossed arms, then sit-down.
  useEffect(() => {
    const blocked = !settings?.autonomousWalking
      || settings.mouseFollow
      || !animations.length
      || settingsOpen
      || aiSettingsOpen
      || privacyDashboardOpen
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
  }, [aiSettingsOpen, animationDurationMs, animationPanelOpen, animations.length, chatOpen, issueAnimation, palmMenuOpen, privacyDashboardOpen, routinePauseUntil, routineStep, settings?.autonomousWalking, settings?.mouseFollow, settingsOpen, visualTest, walkState.phase]);

  useEffect(() => {
    if (visualTest !== 'stationary-walk' || !animations.length) return;
    issueAnimation('play', 'moves/walk.vrma', true);
  }, [animations.length, issueAnimation, visualTest]);

  useEffect(() => {
    if (animationPanelOpen || visualTest) return;
    const id = listening ? 'Custom/hearing.vrma' : chatBusy ? 'reaction/thinking.vrma' : undefined;
    if (!id || !animations.some((animation) => animation.id === id)) return;
    issueAnimation('play', id, true);
    return () => issueAnimation('stop');
  }, [animationPanelOpen, animations, chatBusy, issueAnimation, listening, visualTest]);

  useEffect(() => {
    if (!taskReaction || listening || chatBusy || animationPanelOpen || visualTest) return;
    const id = taskReaction === 'success' ? 'reaction/happy.vrma' : 'reaction/shrug.vrma';
    if (!animations.some((animation) => animation.id === id)) { setTaskReaction(null); return; }
    issueAnimation('play', id);
    const timer = window.setTimeout(() => setTaskReaction(null), animationDurationMs(id));
    return () => window.clearTimeout(timer);
  }, [animationDurationMs, animationPanelOpen, animations, chatBusy, issueAnimation, listening, taskReaction, visualTest]);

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

  const updateSettings = (patch: Partial<Pick<YlwSettings, 'clickThrough' | 'autonomousWalking' | 'mouseFollow' | 'mouseFollowSpeed' | 'mouseFollowDistance' | 'geminiBackupEnabled' | 'geminiModel' | 'personality' | 'conversationHistoryEnabled' | 'longTermMemoryEnabled' | 'fileAccessEnabled' | 'browserAutomationEnabled' | 'mediaAwarenessEnabled' | 'watchTogetherEnabled' | 'activeWindowAwarenessEnabled' | 'focusModeEnabled' | 'interactionFrequency' | 'applicationControlEnabled' | 'executionMode' | 'screenCaptureEnabled' | 'visualTaskActionBudget' | 'microphoneAccessEnabled' | 'allowedDirectories' | 'localActivityHistoryEnabled' | 'confirmationPreference' | 'speechEnabled' | 'speechVoiceUri' | 'speechRate' | 'speechVolume' | 'speechMuted' | 'autonomousBehaviourEnabled' | 'quietMode' | 'humourFrequency' | 'pushToTalkShortcut' | 'whisperExecutablePath' | 'whisperModelPath' | 'avatarScale' | 'startWithWindows'>>) => {
    void window.ylw.settings.update(patch).then(setSettings);
  };
  const toggleListening = async () => {
    if (!settings?.microphoneAccessEnabled) { setRecognizerNotice('Enable microphone access in Privacy & safety before using push-to-talk.'); return; }
    if (!listening) {
      try {
        const status = await window.ylw.voice.recognizerStatus();
        if (!status.available) { setRecognizerNotice(`${status.message} whisper.cpp tiny/base models are typically about 75–150 MB; multilingual models are larger.`); return; }
        speechRef.current?.stop();
        recorderRef.current ??= new PushToTalkRecorder();
        await recorderRef.current.start(microphoneId || undefined, setInputLevel); setListening(true); setRecognizerNotice('Listening locally…');
      } catch (error) { setRecognizerNotice(error instanceof Error ? error.message : 'Microphone recording could not start.'); }
      return;
    }
    try {
      const wav = await recorderRef.current?.stop(); setListening(false); setInputLevel(0);
      if (!wav) throw new Error('No local recording is available.');
      setRecognizerNotice('Transcribing locally…');
      const transcript = await window.ylw.voice.transcribe(wav, recognitionLanguage);
      setChatText(transcript.text); setRecognizerNotice(`Recognized (${transcript.language}): ${transcript.text}`);
      sendChat(transcript.text);
    } catch (error) { setListening(false); setRecognizerNotice(error instanceof Error ? error.message : 'Local transcription failed.'); }
  };
  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    void navigator.mediaDevices.enumerateDevices().then((devices) => setMicrophones(devices.filter((device) => device.kind === 'audioinput'))).catch(() => setRecognizerNotice('Microphone devices are unavailable. Allow microphone access and retry.'));
    const changed = () => { void navigator.mediaDevices.enumerateDevices().then((devices) => setMicrophones(devices.filter((device) => device.kind === 'audioinput'))); };
    navigator.mediaDevices.addEventListener('devicechange', changed);
    return () => navigator.mediaDevices.removeEventListener('devicechange', changed);
  }, []);
  const sendChat = (recognizedText?: string) => {
    const text = (recognizedText ?? chatText).trim();
    if (!text || chatBusy) return;
    if (pendingTaskId) {
      const source = [...chatMessages].reverse().find((item) => item.taskId === pendingTaskId && (item.choices?.length || item.awaitingClarification));
      if (/^(cancel|stop|never mind)$/i.test(text)) { window.ylw.tasks.cancel(pendingTaskId); setPendingTaskId(null); setChatText(''); say('Task cancelled.'); return; }
      if (source?.awaitingClarification) { setChatText(''); void continueClarification(pendingTaskId, text); return; }
      const ordinalWords: Record<string, string> = { first: '1', one: '1', second: '2', two: '2', third: '3', three: '3', fourth: '4', four: '4', fifth: '5', five: '5', sixth: '6', six: '6', seventh: '7', seven: '7', eighth: '8', eight: '8', ninth: '9', nine: '9', tenth: '10', ten: '10' };
      const ordinal = text.match(/^(?:the\s+)?(first|one|second|two|third|three|fourth|four|fifth|five|sixth|six|seventh|seven|eighth|eight|ninth|nine|tenth|ten)(?:\s+(?:one|profile|option))?$/i)?.[1]?.toLowerCase();
      const number = text.match(/^(?:the\s+)?(?:number\s+)?(\d+)(?:st|nd|rd|th)?(?:\s+(?:profile|option))?$/i)?.[1] ?? (ordinal ? ordinalWords[ordinal] : undefined);
      const matches = source?.choices?.filter((choice, index) => number ? index === Number(number) - 1 : choice.label.toLowerCase() === text.toLowerCase() || choice.label.toLowerCase().includes(text.toLowerCase()) || choice.description?.toLowerCase().includes(text.toLowerCase()));
      const referential = /^(?:that one|that|this one|this|open it|use it|open the selected one)$/i.test(text);
      const resolvedMatches = referential && source?.choices?.length === 1 ? source.choices : matches;
      if (resolvedMatches?.length === 1) { setChatText(''); void resumePendingTask(pendingTaskId, resolvedMatches[0].id); return; }
      if (resolvedMatches && resolvedMatches.length > 1) { say('That name matches more than one option. Please choose its number.'); return; }
      if (source?.choices?.length) { say('Choose one of the listed options, or say cancel.'); return; }
    }
    const id = `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    activeChatRequest.current = id;
    setChatText('');
    setChatBusy(true);
    setChatMessages((previous) => [...previous.slice(-9), { id: `${id}_user`, role: 'user', text }, { id, role: 'assistant', text: 'Understanding request…' }]);
    void window.ylw.memory.command(text).then(async (memoryResult) => {
      if (memoryResult.handled) return { id, reply: memoryResult.reply ?? '', emotion: 'neutral' as const, intent: 'conversation' as const };
      const task = await window.ylw.tasks.plan(text);
      if (activeChatRequest.current !== id) return null;
      if (task.status === 'unsupported' && task.title !== 'conversation' && task.title !== 'information' && task.title !== 'reasoning' && task.title !== 'joke') return { id, reply: 'Failed. ' + task.message + taskTraceSummary(task), emotion: 'curious' as const, intent: 'desktop-task' as const };
      if (task.status !== 'unsupported') {
        activeLocalTask.current = task.id;
        if (task.status === 'queued') setChatMessages((previous) => previous.map((message) => message.id === id ? { ...message, text: 'Executing action…' } : message));
        const completed = task.status === 'queued' ? await window.ylw.tasks.execute(task.id) : task;
        if (completed.status === 'awaiting-selection' && completed.choices?.length) {
          setPendingTaskId(completed.id);
          return { id, reply: completed.message + taskTraceSummary(completed), emotion: 'curious' as const, intent: 'desktop-task' as const, taskId: completed.id, choices: completed.choices };
        }
        if (completed.status === 'awaiting-clarification') {
          setPendingTaskId(completed.id);
          return { id, reply: completed.message + taskTraceSummary(completed), emotion: 'curious' as const, intent: 'desktop-task' as const, taskId: completed.id, awaitingClarification: true };
        }
        const state = completed.status === 'completed' ? 'Successfully completed.' : completed.status === 'partial' ? 'Partially completed.' : completed.status === 'awaiting-confirmation' ? 'Waiting for confirmation.' : completed.status === 'failed' ? 'Failed.' : completed.status === 'cancelled' ? 'Cancelled.' : 'Unable to execute.';
        const visualMetrics = completed.adaptiveVisual ? visualTaskMetricsSummary(completed) : '';
        const screenText = requestsScreenText(text) ? capturedScreenText(completed) : undefined;
        const screenTextSummary = screenText ? `\n\nText recognized on the current screen (${screenText.confidence === undefined ? 'local OCR' : `${Math.round(screenText.confidence)}% local OCR confidence`}):\n${screenText.text}` : '';
        if (completed.status === 'completed') setTaskReaction('success');
        else if (completed.status === 'partial' || completed.status === 'failed') setTaskReaction('problem');
        return { id, reply: state + ' ' + completed.message + taskTraceSummary(completed) + visualMetrics + screenTextSummary, emotion: 'curious' as const, intent: 'desktop-task' as const };
      }
      return window.ylw.ai.chat({ id, text });
    }).then((response) => {
      activeLocalTask.current = null;
      if (!response) return;
      if (activeChatRequest.current !== id) return;
      setChatMessages((previous) => previous.map((message) => message.id === id
        ? { ...message, text: !message.text || message.text === 'Understanding request…' || message.text === 'Executing action…' ? response.reply : message.text, response, ...('taskId' in response && response.taskId ? { taskId: response.taskId } : {}), ...('choices' in response && response.choices?.length ? { choices: response.choices } : {}), ...('awaitingClarification' in response && response.awaitingClarification ? { awaitingClarification: true } : {}) }
        : message));
      if (response.reply && !settings?.quietMode) speechRef.current?.speak(response.reply, response.intent === 'joke' ? 1 : 0);
      setChatBusy(false);
      activeChatRequest.current = null;
    }).catch((error: unknown) => {
      activeLocalTask.current = null;
      if (activeChatRequest.current !== id) return;
      const textMessage = readableAiError(error);
      setChatMessages((previous) => previous.map((message) => message.id === id
        ? { ...message, text: !message.text || message.text === 'Understanding request…' || message.text === 'Executing action…' ? textMessage : message.text }
        : message));
      setChatBusy(false);
      activeChatRequest.current = null;
    });
  };
  const cancelChat = () => {
    const id = activeChatRequest.current;
    if (!id) return;
    window.ylw.ai.cancel(id);
    if (activeLocalTask.current) window.ylw.tasks.cancel(activeLocalTask.current);
    activeLocalTask.current = null;
    activeChatRequest.current = null;
    setChatBusy(false);
    setChatMessages((previous) => previous.map((message) => message.id === id && !message.text
      ? { ...message, text: 'Reply cancelled.' }
      : message));
  };
  const continueClarification = async (taskId: string, answer: string) => {
    const id = `clarify_${Date.now()}`;
    setChatBusy(true); activeLocalTask.current = taskId; activeChatRequest.current = id;
    setChatMessages((previous) => [...previous, { id: `${id}_user`, role: 'user', text: answer }, { id, role: 'assistant', text: 'Updating the task…' }]);
    try {
      const replanned = await window.ylw.tasks.clarify(taskId, answer);
      const task = replanned.status === 'queued' ? await window.ylw.tasks.execute(taskId) : replanned;
      const waiting = task.status === 'awaiting-selection' || task.status === 'awaiting-clarification';
      setPendingTaskId(waiting ? task.id : null);
      const state = task.status === 'completed' ? 'Successfully completed.' : task.status === 'partial' ? 'Partially completed.' : waiting ? task.message : `${task.status}.`;
      if (task.status === 'completed') setTaskReaction('success');
      else if (task.status === 'partial' || task.status === 'failed') setTaskReaction('problem');
      const reply = `${state} ${task.message}${taskTraceSummary(task)}`;
      setChatMessages((previous) => previous.map((item) => item.id === id ? { ...item, text: reply, ...(task.choices?.length ? { taskId: task.id, choices: task.choices } : {}), ...(task.status === 'awaiting-clarification' ? { taskId: task.id, awaitingClarification: true } : {}) } : item));
      if (!settings?.quietMode) speechRef.current?.speak(`${state} ${task.message}`, 0);
    } catch (error) {
      setPendingTaskId(null); say(error instanceof Error ? error.message : 'The task could not continue.');
    } finally { activeLocalTask.current = null; if (activeChatRequest.current === id) activeChatRequest.current = null; setChatBusy(false); }
  };
  const resumePendingTask = async (taskId: string, choiceId: string) => {
    setChatBusy(true);
    const selectedLabel = [...chatMessages].reverse().find((item) => item.taskId === taskId)?.choices?.find((choice) => choice.id === choiceId)?.label ?? 'Selected option';
    setChatMessages((previous) => [...previous, { id: `choice_${Date.now()}`, role: 'user', text: selectedLabel }, { id: `resume_${Date.now()}`, role: 'assistant', text: 'Resuming task…' }]);
    try {
      const task = await window.ylw.tasks.resume(taskId, choiceId);
      setPendingTaskId(task.status === 'awaiting-selection' ? task.id : null);
      const state = task.status === 'completed' ? 'Successfully completed.' : task.status === 'partial' ? 'Partially completed.' : task.status === 'failed' ? 'Failed.' : task.status === 'awaiting-selection' ? task.message : `${task.status}.`;
      if (task.status === 'completed') setTaskReaction('success');
      else if (task.status === 'partial' || task.status === 'failed') setTaskReaction('problem');
      const reply = `${state} ${task.message}${taskTraceSummary(task)}`;
      setChatMessages((previous) => previous.map((item) => item.text === 'Resuming task…' ? { ...item, text: reply, ...(task.choices?.length ? { taskId: task.id, choices: task.choices } : {}) } : item));
      if (!settings?.quietMode) speechRef.current?.speak(`${state} ${task.message}`, 0);
    } catch (error) {
      setPendingTaskId(null);
      say(error instanceof Error ? error.message : 'The task could not resume.');
    } finally { setChatBusy(false); }
  };
  const testAiConnection = () => {
    setAiNotice('Testing connection…');
    void window.ylw.ai.testConnection().then((result) => {
      setAiStatus({ provider: 'vireonix', model: 'auto', geminiBackupEnabled: settings?.geminiBackupEnabled ?? false, geminiKeyConfigured: result.geminiKeyConfigured, secureStorageAvailable: result.secureStorageAvailable });
      setAiNotice(result.message);
    }).catch(() => setAiNotice('AI connection test failed.'));
  };
  const downloadVoiceModel = () => {
    setModelDownloadProgress({ received: 0, total: 487_601_967 });
    setRecognizerNotice('Waiting for your approval in the Windows dialog…');
    void window.ylw.voice.downloadModel().then((result) => {
      if (result.ok) {
        setRecognizerNotice('Verified multilingual model installed locally. Choose whisper-cli.exe to finish setup.');
        setModelDownloadProgress(null);
        refreshSettings();
      } else {
        setModelDownloadProgress(null);
        setRecognizerNotice(result.cancelled ? 'Model download cancelled.' : 'Model download did not complete.');
      }
    }).catch((error: unknown) => { setModelDownloadProgress(null); setRecognizerNotice(readableAiError(error)); });
  };
  const saveGeminiKey = () => {
    void window.ylw.ai.setGeminiKey(geminiKey).then((result) => {
      setAiNotice(result.message);
      if (result.ok) setGeminiKey('');
      refreshAiStatus();
    }).catch(() => setAiNotice('Gemini key could not be saved.'));
  };
  const testGeminiBackup = () => {
    setAiNotice('Testing Gemini backup…');
    void window.ylw.ai.testGeminiBackup().then((result) => setAiNotice(result.message)).catch(() => setAiNotice('Gemini backup test failed.'));
  };
  const refreshPrivateMemory = () => {
    void window.ylw.memory.list().then((items) => { setMemoryItems(items); setMemoryVisible(true); setAiNotice('Private memory is stored locally with Windows protected storage.'); })
      .catch((error: unknown) => setAiNotice(readableAiError(error)));
  };
  const savePrivateMemory = () => {
    const value = memoryDraft.trim();
    if (!value) { setAiNotice('Enter a memory to save.'); return; }
    const request = editingMemoryId ? window.ylw.memory.edit(editingMemoryId, value) : window.ylw.memory.add(value);
    void request.then(() => { setMemoryDraft(''); setEditingMemoryId(null); refreshPrivateMemory(); })
      .catch((error: unknown) => setAiNotice(readableAiError(error)));
  };
  const openPrivacyDashboard = () => {
    setSettingsOpen(false);
    setAiSettingsOpen(false);
    void window.ylw.local.activity().then(setLocalActivity);
    setPrivacyDashboardOpen(true);
  };
  const addAllowedDirectory = () => {
    void window.ylw.privacy.chooseDirectory().then((directory) => {
      if (!directory || !settings) return;
      updateSettings({ allowedDirectories: [...settings.allowedDirectories, directory] });
    });
  };
  const emergencyStop = () => {
    void window.ylw.local.emergencyStop().then(() => {
      void window.ylw.local.activity().then(setLocalActivity);
      say('Emergency stop is active. No local tasks can run.');
    });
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
    window.ylw.window.focus();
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
    const dx = next.right.x - next.left.x;
    const dy = next.right.y - next.left.y;
    // Observer's hands can project to nearly the same point in some poses.
    // Keep both palm actions reachable by mouse and keyboard in that case.
    if (Math.abs(dx) < 112 && Math.abs(dy) < 48) {
      const midpoint = (next.left.x + next.right.x) / 2;
      const direction = dx < 0 ? -1 : 1;
      const width = window.innerWidth;
      next = {
        left: { ...next.left, x: Math.max(56, Math.min(width - 56, midpoint - direction * 65)) },
        right: { ...next.right, x: Math.max(68, Math.min(width - 68, midpoint + direction * 65)) },
      };
    }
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
        onAnimationFinished={finishAvatarAnimation}
        interactionCue={spatialReachCue}
        onInteractionComplete={finishSpatialReach}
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
          <label className="follow-range">Avatar size <input type="range" min="0.7" max="1.35" step="0.05" value={settings.avatarScale} onChange={(event) => updateSettings({ avatarScale: Number(event.target.value) })} /><span>{Math.round(settings.avatarScale * 100)}%</span></label>
          <label><input type="checkbox" checked={settings.startWithWindows} onChange={(event) => updateSettings({ startWithWindows: event.target.checked })} /> Start with Windows</label>
          <div className="settings-row">
            <button onClick={() => { setSettingsOpen(false); setAnimationPanelOpen(true); }}>Animations</button>
            <button onClick={() => { setSettingsOpen(false); setChatOpen(false); setDragEnabled(true); say('Drag YLW to a new spot.'); }}>Drag YLW</button>
            <button className="hide-button" onClick={() => { window.ylw.window.setDragging(false); window.ylw.window.hide(); setSettingsOpen(false); }}>Hide YLW</button>
            <button onClick={() => { setSettingsOpen(false); setAiSettingsOpen(true); refreshAiStatus(); }}>AI settings</button>
            <button onClick={openPrivacyDashboard}>Privacy & safety</button>
          </div>
          <p><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Y</kbd> restores clicks, or hides/shows YLW.</p>
        </section>
      )}
      {aiSettingsOpen && (
        <section className="ai-settings-popover" ref={aiSettingsRef} onPointerDown={stopPanelPointer} onPointerMove={stopPanelPointer} onPointerUp={stopPanelPointer} aria-label="YLW AI settings">
          <div className="settings-heading"><span>YLW AI</span><button aria-label="Close AI settings" onClick={() => setAiSettingsOpen(false)}>×</button></div>
          <div className="ai-provider-note"><strong>Primary: Vireonix Cloud</strong><span>Model: auto · no account or API key required</span></div>
          <label>Personality
            <select value={settings.personality} onChange={(event) => updateSettings({ personality: event.target.value as YlwSettings['personality'] })}>
              <option value="friendly">Friendly</option><option value="playful">Playful</option><option value="focused">Focused</option>
            </select>
          </label>
          <label><input type="checkbox" checked={settings.conversationHistoryEnabled} onChange={(event) => updateSettings({ conversationHistoryEnabled: event.target.checked })} /> Short conversation context</label>
          <label><input type="checkbox" checked={settings.longTermMemoryEnabled} onChange={(event) => updateSettings({ longTermMemoryEnabled: event.target.checked })} /> Local long-term memory</label>
          <label><input type="checkbox" checked={settings.speechEnabled} onChange={(event) => updateSettings({ speechEnabled: event.target.checked })} /> Speak replies locally</label>
          <label>Voice <select value={settings.speechVoiceUri ?? ''} onChange={(event) => updateSettings({ speechVoiceUri: event.target.value || undefined })}><option value="">System default</option>{voices.map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} ({voice.lang})</option>)}</select></label>
          <label className="follow-range">Speech speed <input type="range" min="0.7" max="1.4" step="0.1" value={settings.speechRate} onChange={(event) => updateSettings({ speechRate: Number(event.target.value) })} /><span>{settings.speechRate.toFixed(1)}</span></label>
          <label className="follow-range">Speech volume <input type="range" min="0" max="1" step="0.05" value={settings.speechVolume} onChange={(event) => updateSettings({ speechVolume: Number(event.target.value) })} /><span>{Math.round(settings.speechVolume * 100)}</span></label>
          <div className="ai-settings-actions"><button onClick={() => updateSettings({ speechMuted: !settings.speechMuted })}>{settings.speechMuted ? 'Unmute speech' : 'Mute speech'}</button><button onClick={() => speechRef.current?.stop()}>Stop speaking</button></div>
          <div className="ai-provider-note"><strong>Offline push-to-talk</strong><span>{recognizerNotice || (settings.whisperExecutablePath && settings.whisperModelPath ? 'Local whisper.cpp and multilingual model configured.' : 'Local whisper.cpp components were not detected.')}</span></div>
          {modelDownloadProgress && <label>Offline model download <progress max={modelDownloadProgress.total} value={modelDownloadProgress.received} /><span>{Math.floor(modelDownloadProgress.received / 1_048_576)} / 465 MiB</span><button onClick={() => window.ylw.voice.cancelModelDownload()}>Cancel download</button></label>}
          <label>Microphone<select value={microphoneId} onChange={(event) => setMicrophoneId(event.target.value)}><option value="">Default microphone</option>{microphones.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Microphone ${index + 1}`}</option>)}</select></label>
          <label>Recognition language<select value={recognitionLanguage} onChange={(event) => setRecognitionLanguage(event.target.value as 'auto' | 'en' | 'ta')}><option value="auto">Automatic (English, Tamil, Tanglish)</option><option value="en">English</option><option value="ta">Tamil</option></select></label>
          <label>Input level <progress max="1" value={inputLevel} /></label>
          <button onClick={() => { if (!settings.microphoneAccessEnabled) { setRecognizerNotice('Enable microphone access in Privacy & safety first.'); return; } void toggleListening(); }}>Test microphone / transcribe</button>
          <label>Push-to-talk shortcut <input value={settings.pushToTalkShortcut} maxLength={80} onChange={(event) => updateSettings({ pushToTalkShortcut: event.target.value })} /></label>
          <div className="ai-settings-actions"><button onClick={() => void window.ylw.voice.openReleasePage()}>Open official whisper.cpp release</button><button onClick={() => void window.ylw.voice.chooseWhisperExecutable().then((path) => path && updateSettings({ whisperExecutablePath: path }))}>Choose whisper.exe</button><button onClick={() => void window.ylw.voice.chooseWhisperModel().then((path) => path && updateSettings({ whisperModelPath: path }))}>Choose model</button></div>
          <button onClick={downloadVoiceModel} disabled={Boolean(modelDownloadProgress)}>Download multilingual offline model (465 MiB)</button>
          <div className="ai-settings-actions"><button onClick={() => void toggleListening()}>{listening ? 'Stop listening' : 'Push-to-talk'}</button><button onClick={() => { recorderRef.current?.cancel(); window.ylw.voice.cancelTranscription(); setListening(false); setRecognizerNotice('Listening cancelled.'); }}>Cancel listening</button></div>
          <label><input type="checkbox" checked={settings.geminiBackupEnabled} onChange={(event) => updateSettings({ geminiBackupEnabled: event.target.checked })} /> Enable Gemini backup after Vireonix fails</label>
          <label>Gemini backup model <input value={settings.geminiModel} maxLength={120} onChange={(event) => updateSettings({ geminiModel: event.target.value })} placeholder="gemini-2.5-flash" /></label>
          <div className="gemini-key">
            <label>Gemini API key <input type="password" value={geminiKey} onChange={(event) => setGeminiKey(event.target.value)} placeholder={aiStatus?.geminiKeyConfigured ? 'Saved securely' : 'Paste free-tier key'} autoComplete="off" /></label>
            <button onClick={saveGeminiKey}>{geminiKey ? 'Save key' : 'Remove key'}</button>
          </div>
          <div className="ai-settings-actions"><button onClick={testAiConnection}>Test connection</button><button onClick={() => { void window.ylw.ai.clearHistory(); setChatMessages([]); setAiNotice('Conversation context cleared.'); }}>Clear chat</button></div>
          <div className="ai-settings-actions"><button onClick={testGeminiBackup}>Test Gemini backup</button><button onClick={() => { void window.ylw.ai.clearMemory().then(() => setAiNotice('Local conversation memory cleared.')); }}>Clear conversation memory</button></div>
          <div className="ai-settings-actions"><button onClick={refreshPrivateMemory}>{memoryVisible ? 'Refresh private memory' : 'Review private memory'}</button><button onClick={() => { void window.ylw.memory.export().then((result) => setAiNotice(result.ok ? 'Private memory exported to the file you selected.' : 'Export cancelled.')).catch((error: unknown) => setAiNotice(readableAiError(error))); }}>Export</button><button onClick={() => { void window.ylw.memory.clear().then((result) => { if (result.ok) refreshPrivateMemory(); }).catch((error: unknown) => setAiNotice(readableAiError(error))); }}>Clear all</button></div>
          {memoryVisible && <div className="private-memory-list" aria-label="Private memory review">
            {memoryItems.length ? memoryItems.map((item) => <div className="private-memory-item" key={item.id}>
              <span>{item.text}</span>
              <div className="ai-settings-actions"><button onClick={() => { setEditingMemoryId(item.id); setMemoryDraft(item.text); }}>Edit</button><button onClick={() => { void window.ylw.memory.delete(item.id).then(refreshPrivateMemory).catch((error: unknown) => setAiNotice(readableAiError(error))); }}>Delete</button></div>
            </div>) : <em>No saved private memories.</em>}
            <label>{editingMemoryId ? 'Edit memory' : 'Add private memory'}<input value={memoryDraft} maxLength={500} onChange={(event) => setMemoryDraft(event.target.value)} /></label>
            <div className="ai-settings-actions"><button onClick={savePrivateMemory}>{editingMemoryId ? 'Save edit' : 'Remember'}</button></div>
          </div>}
          <p>{aiNotice || 'Cloud chats are sent to Vireonix. Its free service may retain submitted conversations and use chat traces for improvement. Local memory never leaves this PC; sensitive or local data is blocked.'}</p>
        </section>
      )}
      {privacyDashboardOpen && (
        <section className="privacy-dashboard" ref={privacyDashboardRef} onPointerDown={stopPanelPointer} onPointerMove={stopPanelPointer} onPointerUp={stopPanelPointer} aria-label="YLW privacy and safety dashboard">
          <div className="settings-heading"><span>Privacy & safety</span><button aria-label="Close privacy dashboard" onClick={() => setPrivacyDashboardOpen(false)}>×</button></div>
          <p className="privacy-note">Local task access is off by default. Enabled actions use the local permission and confirmation checks.</p>
          <label><input type="checkbox" checked={settings.fileAccessEnabled} onChange={(event) => updateSettings({ fileAccessEnabled: event.target.checked })} /> File access (approved folders only)</label>
          <label><input type="checkbox" checked={settings.browserAutomationEnabled} onChange={(event) => updateSettings({ browserAutomationEnabled: event.target.checked })} /> Browser automation</label>
          <label><input type="checkbox" checked={settings.mediaAwarenessEnabled} onChange={(event) => updateSettings({ mediaAwarenessEnabled: event.target.checked })} /> Local media awareness and playback controls</label>
          <label><input type="checkbox" checked={settings.watchTogetherEnabled} disabled={!settings.mediaAwarenessEnabled} onChange={(event) => updateSettings({ watchTogetherEnabled: event.target.checked })} /> Watch together comments (local metadata only)</label>
          <label><input type="checkbox" checked={settings.activeWindowAwarenessEnabled} onChange={(event) => updateSettings({ activeWindowAwarenessEnabled: event.target.checked })} /> Local active app and break awareness (process names only)</label>
          <label><input type="checkbox" checked={settings.focusModeEnabled} onChange={(event) => updateSettings({ focusModeEnabled: event.target.checked })} /> Focus mode (suppress companion comments)</label>
          <label>Interaction frequency <select value={settings.interactionFrequency} onChange={(event) => updateSettings({ interactionFrequency: event.target.value as YlwSettings['interactionFrequency'] })}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></label>
          <label><input type="checkbox" checked={settings.applicationControlEnabled} onChange={(event) => updateSettings({ applicationControlEnabled: event.target.checked })} /> Application & system control</label>
          <label>Execution mode
            <select aria-label="Execution mode in settings" value={settings.executionMode} onChange={(event) => updateSettings({ executionMode: event.target.value as YlwSettings['executionMode'] })}>
              <option value="cursor">Cursor Mode — Human-like interaction</option>
              <option value="automation">Automation Mode — Direct and efficient execution</option>
            </select>
          </label>
          {chatBusy && <p className="execution-mode-note">The current task is finishing in its selected mode. Change modes after it ends.</p>}
          <label><input type="checkbox" checked={settings.screenCaptureEnabled} onChange={(event) => updateSettings({ screenCaptureEnabled: event.target.checked })} /> One-shot screen capture and local English OCR</label>
          <label className="follow-range">Visual task action budget <input type="range" min="4" max="24" step="1" value={settings.visualTaskActionBudget} onChange={(event) => updateSettings({ visualTaskActionBudget: Number(event.target.value) })} /><span>{settings.visualTaskActionBudget}</span></label>
          <label><input type="checkbox" checked={settings.microphoneAccessEnabled} onChange={(event) => updateSettings({ microphoneAccessEnabled: event.target.checked })} /> Microphone access for local push-to-talk</label>
          <label><input type="checkbox" checked={settings.localActivityHistoryEnabled} onChange={(event) => updateSettings({ localActivityHistoryEnabled: event.target.checked })} /> Keep redacted local activity history</label>
          <label><input type="checkbox" checked={settings.autonomousBehaviourEnabled} onChange={(event) => updateSettings({ autonomousBehaviourEnabled: event.target.checked })} /> Autonomous companion behaviour</label>
          <label><input type="checkbox" checked={settings.quietMode} onChange={(event) => { updateSettings({ quietMode: event.target.checked }); if (event.target.checked) speechRef.current?.stop(); }} /> Quiet mode</label>
          <label>Humour frequency <select value={settings.humourFrequency} onChange={(event) => updateSettings({ humourFrequency: event.target.value as YlwSettings['humourFrequency'] })}><option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option></select></label>
          <label>Confirmation preference <select value={settings.confirmationPreference} onChange={(event) => updateSettings({ confirmationPreference: event.target.value as YlwSettings['confirmationPreference'] })}><option value="always">Confirm every protected action</option><option value="summary">Show a task summary before confirmation</option></select></label>
          <div className="allowed-directories"><strong>Approved directories</strong>{settings.allowedDirectories.length ? settings.allowedDirectories.map((directory, index) => <div key={directory}><span>{directory}</span><button onClick={() => updateSettings({ allowedDirectories: settings.allowedDirectories.filter((_, current) => current !== index) })}>Remove</button></div>) : <em>None selected</em>}<button onClick={addAllowedDirectory}>Add directory</button></div>
          <div className="privacy-actions"><button className="emergency-stop" onClick={emergencyStop}>Emergency stop</button><button onClick={() => { void window.ylw.local.clearEmergencyStop(); say('Emergency stop cleared.'); }}>Clear stop</button></div>
          <div className="activity-list"><strong>Local activity (redacted)</strong>{localActivity.slice(-4).reverse().map((entry) => <span key={`${entry.timestamp}-${entry.action}`}>{entry.action}: {entry.decision}</span>)}</div>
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
          <div className="execution-mode-row">
            <label htmlFor="chat-execution-mode">Execution mode</label>
            <select id="chat-execution-mode" aria-label="Execution mode in chat" value={settings?.executionMode ?? 'cursor'} disabled={!settings} onChange={(event) => updateSettings({ executionMode: event.target.value as YlwSettings['executionMode'] })}>
              <option value="cursor">Cursor Mode — Human-like interaction</option>
              <option value="automation">Automation Mode — Direct and efficient execution</option>
            </select>
            <span>Active: {(settings?.executionMode ?? 'cursor') === 'cursor' ? 'Cursor Mode' : 'Automation Mode'}</span>
          </div>
          {chatBusy && <p className="execution-mode-note">The current task is finishing in its selected mode. Change modes after it ends.</p>}
          <div className="chat-message-list" aria-label="Recent conversation">
            {chatMessages.slice(-3).map((item) => item.text && <div className={`chat-message chat-message-${item.role}`} key={item.id} role="text" aria-label={item.text}>
              {item.text}
              {item.choices?.map((choice, index) => <button className="chat-task-choice" key={`${choice.description ?? choice.label}:${choice.id}`} onClick={() => item.taskId && void resumePendingTask(item.taskId, choice.id)}>{index + 1}. {choice.label}{choice.description ? ` — ${choice.description}` : ''}</button>)}
            </div>)}
          </div>
          <div className="chat-input-row" ref={chatInputRowRef}><input
              autoFocus
              value={chatText}
              onChange={(event) => setChatText(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); sendChat(); } }}
              onFocus={() => {
                window.ylw.window.focus();
                setIsTyping(true);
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
            <button className={listening ? 'chat-stop' : 'chat-send'} onMouseDown={(event) => event.preventDefault()} onClick={() => void toggleListening()} aria-label={listening ? 'Stop local listening' : 'Start local push-to-talk'}>{listening ? 'Mic…' : 'Mic'}</button>
            {chatBusy ? <button className="chat-stop" onMouseDown={(event) => event.preventDefault()} onClick={cancelChat}>Stop</button> : <button className="chat-send" onMouseDown={(event) => event.preventDefault()} onClick={() => sendChat()} disabled={!chatText.trim()}>Send</button>}
          </div>
        </section>
      )}
    </main>
  );
}

function welcomeBackMessage(frequency: YlwSettings['humourFrequency']): string {
  const jokes = ['Welcome back! I kept your spot warm.', 'Welcome back! The desktop behaved while you were away.'];
  const chance = frequency === 'high' ? 0.6 : frequency === 'low' ? 0.12 : 0.32;
  return Math.random() < chance ? jokes[Math.floor(Math.random() * jokes.length)] : 'Welcome back! Ready when you are.';
}

function visualTaskMetricsSummary(task: YlwTask): string {
  const trace = task.state?.visualDecisionTrace ?? [];
  const metrics = task.state?.visualActionMetrics ?? [];
  if (!trace.length && !metrics.length) return '';
  const actions = trace.filter((entry) => entry.status === 'action').length;
  const verified = metrics.filter((entry) => entry.verified).length;
  const inference = trace.reduce((sum, entry) => sum + (entry.inferenceMs ?? 0), 0);
  const captures = trace.reduce((sum, entry) => sum + (entry.captureMs ?? 0), 0);
  const execution = metrics.reduce((sum, entry) => sum + (entry.executionMs ?? 0), 0);
  const cacheHits = trace.filter((entry) => entry.cacheHit).length;
  const observer = metrics.flatMap((entry) => entry.observerSyncMs ?? []);
  const observerAverage = observer.length ? `${Math.round(observer.reduce((sum, value) => sum + value, 0) / observer.length)} ms` : 'not used';
  const elapsed = task.state?.visualRun ? `${Math.round((Date.now() - task.state.visualRun.startedAt) / 1000)} s` : 'not recorded';
  return ` Visual trace: ${trace.length} decisions; ${verified}/${actions} selected actions verified; local model ${Math.round(inference / 1000)} s total; fresh capture ${Math.round(captures / 1000)} s total; action handlers ${Math.round(execution / 1000)} s total; unchanged-state cache hits ${cacheHits}; Observer synchronization ${observerAverage}; task elapsed ${elapsed}.`;
}

function requestsScreenText(request: string): boolean {
  return /\b(?:read|transcribe|extract|quote)\b.*\b(?:text|words?)\b.*\b(?:visible|shown|current|screen|display)\b/i.test(request);
}

function capturedScreenText(task: YlwTask): { text: string; confidence?: number } | undefined {
  const visual = task.state?.lastObservation?.data?.visual;
  if (!visual || typeof visual !== 'object' || Array.isArray(visual)) return undefined;
  const data = visual as Record<string, unknown>;
  if (typeof data.text !== 'string' || !data.text.trim()) return undefined;
  return { text: data.text.trim().slice(0, 4_000), ...(typeof data.confidence === 'number' ? { confidence: data.confidence } : {}) };
}

function taskTraceSummary(task: YlwTask): string {
  const entries = task.trace ?? [];
  if (!entries.length) return '';
  const order = ['planning', 'permission', 'observer', 'execution', 'verification', 'task'] as const;
  const latest = new Map<NonNullable<YlwTask['trace']>[number]['stage'], NonNullable<YlwTask['trace']>[number]>();
  for (const entry of entries) latest.set(entry.stage, entry);
  const parts = order.flatMap((stage) => {
    const entry = latest.get(stage);
    return entry ? [`${stage} ${entry.status}${entry.toolId ? ` (${entry.toolId})` : ''}: ${entry.message.replace(/\s+/g, ' ').slice(0, 160)}`] : [];
  });
  return parts.length ? ` Execution trace: ${parts.join(' | ')}.` : '';
}

function readableAiError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'YLW could not complete that reply.';
  try {
    const parsed = JSON.parse(message) as { message?: unknown };
    return typeof parsed.message === 'string' ? parsed.message : message;
  } catch {
    return message;
  }
}
