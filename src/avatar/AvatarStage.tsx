import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import {
  VRMAnimationLoaderPlugin,
  createVRMAnimationClip,
  type VRMAnimation,
} from '@pixiv/three-vrm-animation';
import { solveVrmArmReach } from '../../electron/spatial/vrm-reach';

export interface PalmScreenPositions {
  left: { x: number; y: number };
  right: { x: number; y: number };
}

interface AvatarStageProps {
  avatarUrl: string | null;
  scale: number;
  hovered: boolean;
  walkState: WalkState;
  idleAnimationIds: string[];
  animationIds: string[];
  animationCommand: AvatarAnimationCommand | null;
  onAvatarError: (message: string) => void;
  onAnimationFinished: (id: string) => void;
  interactionCue: { actionId: string; targetPoint: { x: number; y: number } } | null;
  onInteractionComplete: (actionId: string, reached: boolean) => void;
  lookDown: boolean;
  showPalmControls: boolean;
  onPalmPositions: (positions: PalmScreenPositions) => void;
}

export type AvatarAnimationCommand =
  | { token: number; kind: 'play'; id: string; loop: boolean }
  | { token: number; kind: 'pause' }
  | { token: number; kind: 'stop' };

interface AnimatedAvatar {
  root: THREE.Object3D;
  update: (elapsed: number, delta: number) => 'reached' | 'unreachable' | 'pending' | undefined;
  setReachTarget?: (target: THREE.Vector3 | null) => void;
  getReachContact?: () => THREE.Object3D | undefined;
  react?: () => void;
  play?: (id: string, loop: boolean) => Promise<void>;
  pause?: () => void;
  returnToIdle?: () => Promise<void>;
  getPalmNodes?: () => { left: THREE.Object3D; right: THREE.Object3D } | null;
  dispose?: () => void;
}

const WORLD_UNITS_PER_PIXEL = 10.3 / 485;

export function AvatarStage({ avatarUrl, scale, hovered, walkState, idleAnimationIds, animationIds, animationCommand, onAvatarError, onAnimationFinished, interactionCue, onInteractionComplete, lookDown, showPalmControls, onPalmPositions }: AvatarStageProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const walkStateRef = useRef<WalkState>(walkState);
  const avatarPositionRef = useRef<AvatarOverlayPosition>({ x: 180, y: 262 });
  const idleAnimationIdsRef = useRef<string[]>(idleAnimationIds);
  const animationIdsRef = useRef<string[]>(animationIds);
  const animationCommandRef = useRef<AvatarAnimationCommand | null>(animationCommand);
  const onAnimationFinishedRef = useRef(onAnimationFinished);
  const interactionCueRef = useRef(interactionCue);
  const onInteractionCompleteRef = useRef(onInteractionComplete);
  const lookDownRef = useRef(lookDown);
  const showPalmControlsRef = useRef(showPalmControls);
  const onPalmPositionsRef = useRef(onPalmPositions);
  if (walkState.phase !== walkStateRef.current.phase || walkState.sequence !== walkStateRef.current.sequence) {
    walkStateRef.current = walkState;
  }
  idleAnimationIdsRef.current = idleAnimationIds;
  animationIdsRef.current = animationIds;
  animationCommandRef.current = animationCommand;
  onAnimationFinishedRef.current = onAnimationFinished;
  interactionCueRef.current = interactionCue;
  onInteractionCompleteRef.current = onInteractionComplete;
  lookDownRef.current = lookDown;
  showPalmControlsRef.current = showPalmControls;
  onPalmPositionsRef.current = onPalmPositions;
  const stateRef = useRef<{
    host: THREE.Group;
    active: AnimatedAvatar | null;
    renderer: THREE.WebGLRenderer;
    targetAvatarPosition: THREE.Vector3;
    placeAvatar: (immediate?: boolean) => void;
  } | null>(null);
  const completedInteractionId = useRef<string | null>(null);
  const interactionStartedAt = useRef<{ actionId: string; timestamp: number } | null>(null);

  useEffect(() => {
    const element = hostRef.current;
    if (!element) return;

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-3.9, 3.9, 5.15, -5.15, 0.1, 100);
    camera.position.set(0, 0.45, 10);
    camera.lookAt(0, 0.45, 0);

    // Retain one frame only for the development renderer-capture route. The
    // normal desktop companion keeps the faster default framebuffer behavior.
    const renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: new URLSearchParams(window.location.search).get('captureCanvas') === '1',
    });
    renderer.setClearColor(0x000000, 0);
    // A 1.5 DPR ceiling keeps the detailed VRM crisp without overloading AMD
    // integrated GPUs at desktop-companion window sizes.
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Preserve Observer's original material response without an extra filmic
    // curve in Electron.
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.toneMappingExposure = 1;
    let renderedWidth = element.clientWidth;
    let renderedHeight = element.clientHeight;
    renderer.setSize(renderedWidth, renderedHeight, false);
    element.appendChild(renderer.domElement);

    scene.add(new THREE.HemisphereLight(0xffe4d5, 0x61768a, 2.6));
    const key = new THREE.DirectionalLight(0xffd6bd, 3.2);
    key.position.set(-4, 6, 7);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffffff, 1.4);
    fill.position.set(5, 2, 4);
    scene.add(fill);

    const host = new THREE.Group();
    scene.add(host);
    const targetAvatarPosition = new THREE.Vector3();
    const placeAvatar = (immediate = false) => {
      const active = runtime.active;
      if (!active) return;
      const { x, y } = avatarPositionRef.current;
      targetAvatarPosition.set(
        (x - renderedWidth / 2) * WORLD_UNITS_PER_PIXEL,
        camera.position.y + (renderedHeight / 2 - y) * WORLD_UNITS_PER_PIXEL,
        0,
      );
      if (immediate) active.root.position.copy(targetAvatarPosition);
    };
    // The overlay and WebGL context remain persistent. Observer is moved by
    // this root transform rather than by moving the layered native window.
    const runtime = { host, active: null as AnimatedAvatar | null, renderer, targetAvatarPosition, placeAvatar };
    stateRef.current = runtime;

    const resize = (force = false) => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      // BrowserWindow position changes can produce redundant layout observer
      // notifications. Reallocating the WebGL drawing buffer for an unchanged
      // size clears a transparent canvas for a frame and looks like a blink.
      if (!width || !height || (!force && width === renderedWidth && height === renderedHeight)) return;
      renderedWidth = width;
      renderedHeight = height;
      const viewHeight = height * WORLD_UNITS_PER_PIXEL;
      const aspect = width / height;
      camera.left = -(viewHeight * aspect) / 2;
      camera.right = (viewHeight * aspect) / 2;
      camera.top = viewHeight / 2;
      camera.bottom = -viewHeight / 2;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
      placeAvatar(true);
    };
    const resizeObserver = new ResizeObserver(() => resize());
    resizeObserver.observe(element);
    resize(true);

    let contextLost = false;
    const onContextLost = (event: Event) => {
      event.preventDefault();
      contextLost = true;
      console.warn('[YLW] WebGL context lost; retaining the Observer scene until restoration.');
    };
    const onContextRestored = () => {
      contextLost = false;
      renderer.setSize(renderedWidth, renderedHeight, false);
      console.info('[YLW] WebGL context restored without recreating the Observer scene.');
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    let frame = 0;
    let previous = performance.now();
    let lastRendered = previous;
    const draw = (now: number) => {
      if (now - lastRendered < 1000 / 30) {
        frame = requestAnimationFrame(draw);
        return;
      }
      const delta = Math.min((now - previous) / 1000, 0.08);
      previous = now;
      lastRendered = now;
      const active = runtime.active;
      // A transparent Electron window can transiently report `hidden` while
      // its bounds are changing. Continue drawing so walking never produces
      // a blank companion window.
      if (active && !contextLost) {
        // The main process publishes cursor-follow targets at a low rate.
        // Interpolate them only here, in the one persistent RAF render loop,
        // so screen movement remains smooth without moving BrowserWindow.
        active.root.position.lerp(runtime.targetAvatarPosition, 1 - Math.exp(-delta * 15));
        const cue = interactionCueRef.current;
        let reachResult: 'reached' | 'unreachable' | 'pending' | undefined;
        if (cue) {
          if (interactionStartedAt.current?.actionId !== cue.actionId) interactionStartedAt.current = { actionId: cue.actionId, timestamp: now };
          const target = new THREE.Vector3(
            (cue.targetPoint.x - renderedWidth / 2) * WORLD_UNITS_PER_PIXEL,
            camera.position.y + (renderedHeight / 2 - cue.targetPoint.y) * WORLD_UNITS_PER_PIXEL,
            0,
          );
          active.setReachTarget?.(target);
          reachResult = active.update(now / 1000, delta);
          const timedOut = now - interactionStartedAt.current.timestamp > 3_500;
          if ((reachResult === 'reached' || reachResult === 'unreachable' || timedOut) && completedInteractionId.current !== cue.actionId) {
            completedInteractionId.current = cue.actionId;
            const palms = active.getPalmNodes?.();
            const projectPalm = (node: THREE.Object3D | undefined) => {
              if (!node) return undefined;
              const point = node.getWorldPosition(new THREE.Vector3()).project(camera);
              return { x: Number(((point.x + 1) * renderedWidth / 2).toFixed(1)), y: Number(((1 - point.y) * renderedHeight / 2).toFixed(1)) };
            };
            const projectedHands = palms ? { left: projectPalm(palms.left), right: projectPalm(palms.right) } : undefined;
            const contact = active.getReachContact?.();
            console.info(`[YLW] Observer hand contact ${cue.actionId}: result=${reachResult ?? 'timeout'}; reached=${reachResult === 'reached'}; targetDip=${cue.targetPoint.x.toFixed(1)},${cue.targetPoint.y.toFixed(1)}; avatarDip=${avatarPositionRef.current.x.toFixed(1)},${avatarPositionRef.current.y.toFixed(1)}; hands=${JSON.stringify(projectedHands)}; contact=${contact?.name || 'unknown'}:${JSON.stringify(projectPalm(contact))}; canvas=${renderedWidth}x${renderedHeight}.`);
            onInteractionCompleteRef.current(cue.actionId, reachResult === 'reached');
          }
        } else {
          completedInteractionId.current = null;
          interactionStartedAt.current = null;
          active.setReachTarget?.(null);
          active.update(now / 1000, delta);
        }
        if (showPalmControlsRef.current) {
          const palms = active.getPalmNodes?.();
          if (palms) {
            const project = (node: THREE.Object3D) => {
              const position = node.getWorldPosition(new THREE.Vector3()).project(camera);
              return { x: (position.x + 1) * renderedWidth / 2, y: (1 - position.y) * renderedHeight / 2 };
            };
            onPalmPositionsRef.current({ left: project(palms.left), right: project(palms.right) });
          }
        }
        renderer.render(scene, camera);
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      runtime.active?.dispose?.();
      if (runtime.active && !runtime.active.dispose) disposeObject(runtime.active.root);
      renderer.dispose();
      renderer.domElement.remove();
      if (stateRef.current === runtime) stateRef.current = null;
    };
  }, []);

  useEffect(() => {
    const state = stateRef.current;
    if (!state) return;
    // Scale only the character root. Scaling the shared overlay host would
    // also scale its screen-space position and looks like an automatic zoom.
    state.active?.root.scale.setScalar(scale);
  }, [scale]);

  useEffect(() => {
    const applyPosition = (position: AvatarOverlayPosition) => {
      avatarPositionRef.current = position;
      stateRef.current?.placeAvatar();
    };
    const stop = window.ylw.onAvatarPosition(applyPosition);
    void window.ylw.window.getAvatarPosition().then(applyPosition);
    return stop;
  }, []);

  useEffect(() => {
    const state = stateRef.current;
    if (!state?.active) return;
    state.active.root.userData.ylwHovered = hovered;
  }, [hovered]);

  useEffect(() => {
    const state = stateRef.current;
    if (!state?.active) return;
    state.active.root.userData.ylwWalkState = walkState;
  }, [walkState]);

  useEffect(() => {
    // Curved mouse following can change heading up to the cursor polling
    // rate. Deliver those updates straight to the persistent Three.js scene
    // instead of requiring React to re-render the whole companion.
    const applyWalkState = (next: WalkState) => {
      walkStateRef.current = next;
      const active = stateRef.current?.active;
      if (active) active.root.userData.ylwWalkState = next;
    };
    const stop = window.ylw.onWalkState(applyWalkState);
    void window.ylw.window.getWalkState().then(applyWalkState);
    return stop;
  }, []);

  useEffect(() => {
    const command = animationCommand;
    const active = stateRef.current?.active;
    if (!command || !active) return;
    if (command.kind === 'play') void active.play?.(command.id, command.loop);
    else if (command.kind === 'pause') active.pause?.();
    else void active.returnToIdle?.();
  }, [animationCommand]);

  useEffect(() => {
    const state = stateRef.current;
    if (!state) return;
    let cancelled = false;
    if (!avatarUrl) {
      state.active?.dispose?.();
      if (state.active && !state.active.dispose) disposeObject(state.active.root);
      state.host.clear();
      state.active = null;
      onAvatarError('The bundled YLW VRM could not be resolved. The legacy avatar will not be substituted.');
      return;
    }
    void loadObserverVrm(
      avatarUrl,
      idleAnimationIdsRef.current,
      animationIdsRef.current,
      (id) => onAnimationFinishedRef.current(id),
      () => lookDownRef.current,
    )
      .then((avatar) => {
        if (cancelled) {
          avatar.dispose?.();
          if (!avatar.dispose) disposeObject(avatar.root);
          return;
        }
        state.active?.dispose?.();
        if (state.active && !state.active.dispose) disposeObject(state.active.root);
        state.host.clear();
        avatar.root.userData.ylwWalkState = walkStateRef.current;
        state.host.add(avatar.root);
        state.active = avatar;
        avatar.root.scale.setScalar(scale);
        state.placeAvatar(true);
        const command = animationCommandRef.current;
        if (command?.kind === 'play') void avatar.play?.(command.id, command.loop);
        else if (command?.kind === 'pause') avatar.pause?.();
        else if (command?.kind === 'stop') void avatar.returnToIdle?.();
        console.info('[YLW] VRM scene is ready for rendering.');
        window.ylw.avatar.ready();
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          console.error('[YLW] VRM load failed. No procedural fallback was used.', error);
          onAvatarError(error instanceof Error ? error.message : 'YLW could not load that VRM avatar.');
        }
      });
    return () => { cancelled = true; };
  }, [avatarUrl, onAvatarError]);

  return <div className="avatar-stage" ref={hostRef} aria-label="YLW 3D companion" />;
}

const DEFAULT_IDLE_ANIMATION = 'idle/happy-idle.vrma';
const WALK_ANIMATION = 'moves/walk.vrma';
const ARMS_CROSSED_ANIMATION = 'idle/arms-crossed.vrma';
const SIT_DOWN_ANIMATION = 'moves/sit-down.vrma';
const CROSS_FADE_SECONDS = 0.26;

/**
 * The Observer runtime is deliberately separate from the old temporary rig.
 * It leaves imported materials and geometry alone and maps downloaded VRMA
 * clips onto Observer's humanoid through three-vrm-animation.
 */
async function loadObserverVrm(
  url: string,
  idleAnimationIds: string[],
  animationIds: string[],
  onAnimationFinished: (id: string) => void,
  shouldLookDown: () => boolean,
): Promise<AnimatedAvatar> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.loadAsync(url);
  const vrm = gltf.userData.vrm as VRM | undefined;
  if (!vrm) throw new Error('Observer.vrm did not contain a readable VRM avatar.');
  if (vrm.meta?.metaVersion === '0') VRMUtils.rotateVRM0(vrm);

  const initialBounds = new THREE.Box3().setFromObject(vrm.scene);
  const height = initialBounds.max.y - initialBounds.min.y;
  if (!Number.isFinite(height) || height < 0.01) throw new Error('Observer.vrm has no visible geometry.');
  vrm.scene.scale.setScalar(5.25 / height);
  const scaledBounds = new THREE.Box3().setFromObject(vrm.scene);
  const groundY = -2.35;
  vrm.scene.position.y = groundY - scaledBounds.min.y;
  const baseY = vrm.scene.position.y;

  const turnRoot = new THREE.Group();
  turnRoot.name = 'Observer full-body locomotion pivot';
  turnRoot.add(vrm.scene);
  const player = new VrmAnimationPlayer(vrm, idleAnimationIds, onAnimationFinished);
  const leftPalm = vrm.humanoid?.getRawBoneNode('leftHand');
  const rightPalm = vrm.humanoid?.getRawBoneNode('rightHand');
  const rightContact = vrm.humanoid?.getRawBoneNode('rightIndexDistal') ?? rightPalm;
  const leftContact = vrm.humanoid?.getRawBoneNode('leftIndexDistal') ?? leftPalm;
  const rightArm = {
    upper: vrm.humanoid?.getRawBoneNode('rightUpperArm'),
    lower: vrm.humanoid?.getRawBoneNode('rightLowerArm'),
    hand: rightContact,
  };
  const leftArm = {
    upper: vrm.humanoid?.getRawBoneNode('leftUpperArm'),
    lower: vrm.humanoid?.getRawBoneNode('leftLowerArm'),
    hand: leftContact,
  };
  let reachTarget: THREE.Vector3 | null = null;
  let activeArm = rightArm.upper && rightArm.lower && rightArm.hand ? rightArm : leftArm;
  let armChosenForReach = false;
  let reachPausedAnimation = false;
  const typingBones = [
    // Observer's positive X pitch exposes the back/top of the head. Negative
    // X keeps the face toward the viewer while glancing down; Y adds a small,
    // natural side angle toward the text composer.
    {
      bone: vrm.humanoid?.getRawBoneNode('neck'),
      pitch: -0.42,
      yaw: 0.24,
    },
    {
      bone: vrm.humanoid?.getRawBoneNode('head'),
      pitch: -0.3,
      yaw: 0.16,
    },
  ].filter((entry): entry is {
    bone: THREE.Object3D;
    pitch: number;
    yaw: number;
  } => Boolean(entry.bone));
  // The stationary routine is cached up front. Other downloaded clips remain
  // lazy so the overlay stays light on integrated GPUs.
  void player.preload([DEFAULT_IDLE_ANIMATION, WALK_ANIMATION, ARMS_CROSSED_ANIMATION, SIT_DOWN_ANIMATION]);
  if (new URLSearchParams(window.location.search).get('animationTest') === '1') {
    const failures = await player.validateAll(animationIds);
    console.info(`[YLW] VRMA Observer compatibility test: ${animationIds.length - failures.length}/${animationIds.length} clips loaded.`);
    failures.forEach((failure) => console.error(`[YLW] VRMA compatibility failure: ${failure}`));
  }
  await player.returnToIdle();

  const facing = new THREE.Quaternion();
  const targetFacing = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  let acknowledgedTurn = -1;
  let previousWalkSequence = -1;
  let previousWalkPhase: WalkState['phase'] | null = null;

  return {
    root: turnRoot,
    play: (id, loop) => player.play(id, loop),
    pause: () => player.pause(),
    returnToIdle: () => player.returnToIdle(),
    setReachTarget: (target) => {
      reachTarget = target?.clone() ?? null;
      if (!target) {
        armChosenForReach = false;
        if (reachPausedAnimation) { reachPausedAnimation = false; void player.returnToIdle(); }
      }
      else {
        turnRoot.updateMatrixWorld(true);
        if (!armChosenForReach) {
          player.pause();
          reachPausedAnimation = true;
          armChosenForReach = true;
          // Observer's authored arm pose and body yaw can project anatomical
          // left/right arms to either side of the screen. Choose the hand that
          // is actually nearest to the grounded target, then let the IK solver
          // finish the verified contact.
          const candidates = [leftArm, rightArm].filter((candidate) => candidate.upper && candidate.lower && candidate.hand);
          const nearest = candidates.map((candidate) => {
            const position = candidate.hand!.getWorldPosition(new THREE.Vector3());
            const dx = position.x - target.x;
            const dy = position.y - target.y;
            return { candidate, distance: dx * dx + dy * dy };
          }).sort((first, second) => first.distance - second.distance)[0];
          if (nearest) activeArm = nearest.candidate;
        }
        activeArm.upper?.updateWorldMatrix(true, true);
      }
    },
    getReachContact: () => activeArm.hand ?? undefined,
    getPalmNodes: () => leftPalm && rightPalm ? { left: leftPalm, right: rightPalm } : null,
    react: () => { void player.play('reaction/clap.vrma', false); },
    update: (_elapsed, delta) => {
      const walkState = turnRoot.userData.ylwWalkState as WalkState | undefined;
      const direction = walkState?.direction;
      // Screen-space angles map to Observer's calibrated forward axis: down
      // (toward the viewer) is 0, right is +PI/2, up is PI, and left is
      // -PI/2. Quaternion slerp always takes the shortest upright path.
      const yaw = typeof walkState?.facingAngle === 'number'
        ? walkState.facingAngle
        : direction === 'LEFT' ? -Math.PI / 2 : direction === 'RIGHT' ? Math.PI / 2 : 0;
      targetFacing.copy(facing).multiply(new THREE.Quaternion().setFromAxisAngle(up, yaw));
      const remainingTurn = turnRoot.quaternion.angleTo(targetFacing);
      // Quaternion slerp retains the shortest upright turn path. Cap the
      // angular change so a delayed frame cannot make a fast cursor reversal
      // look like an instant 180-degree body snap.
      const easedTurn = 1 - Math.exp(-delta * 8);
      const maxTurnRadians = 4.2 * delta;
      const turnFraction = remainingTurn > 0.0001 ? Math.min(easedTurn, maxTurnRadians / remainingTurn) : 1;
      turnRoot.quaternion.slerp(targetFacing, turnFraction);

      if (
        walkState?.phase === 'TURNING'
        && acknowledgedTurn !== walkState.sequence
        && turnRoot.quaternion.angleTo(targetFacing) < 0.012
      ) {
        acknowledgedTurn = walkState.sequence;
        window.ylw.avatar.turnComplete(walkState.sequence);
      }
      // confirmTurn intentionally keeps the sequence number when it changes
      // TURNING -> WALKING. Track phase as a separate transition key so that
      // the downloaded walk loop is started exactly once for that transition.
      if (walkState && (walkState.sequence !== previousWalkSequence || walkState.phase !== previousWalkPhase)) {
        previousWalkSequence = walkState.sequence;
        previousWalkPhase = walkState.phase;
        if (walkState.phase === 'WALKING') void player.play(WALK_ANIMATION, true);
        if (walkState.phase === 'STOPPING' || walkState.phase === 'IDLE') void player.returnToIdle();
      }
      const hoverLift = turnRoot.userData.ylwHovered ? 0.055 : 0;
      vrm.scene.position.y += (baseY + hoverLift - vrm.scene.position.y) * Math.min(1, delta * 9);
      player.update(delta);
      vrm.update(delta);
      if (reachTarget) {
        const { upper, lower, hand } = activeArm;
        if (!upper || !lower || !hand) return 'unreachable';
        turnRoot.updateMatrixWorld(true);
        // The desktop camera is orthographic, so only x/y affect visible
        // contact. Match depth to the live fingertip on every frame instead
        // of spending arm reach on an invisible camera-axis offset.
        const contactPlaneTarget = reachTarget.clone();
        contactPlaneTarget.z = hand.getWorldPosition(new THREE.Vector3()).z;
        return solveVrmArmReach(upper, lower, hand, contactPlaneTarget);
      }
      // Observer renders from raw Mixamo bones. Apply the front-facing typing
      // glance after every VRM update so animations cannot cancel it.
      for (const entry of typingBones) {
        if (shouldLookDown()) {
          entry.bone.rotateX(entry.pitch);
          entry.bone.rotateY(entry.yaw);
        }
      }
    },
    dispose: () => {
      player.dispose();
      disposeObject(turnRoot);
    },
  };
}

class VrmAnimationPlayer {
  private readonly mixer: THREE.AnimationMixer;
  private readonly loader = new GLTFLoader();
  private readonly clips = new Map<string, THREE.AnimationClip>();
  private readonly pending = new Map<string, Promise<THREE.AnimationClip>>();
  private current: { id: string; action: THREE.AnimationAction; loop: boolean } | null = null;
  private requestVersion = 0;

  constructor(
    private readonly vrm: VRM,
    private readonly idleIds: string[],
    private readonly onAnimationFinished: (id: string) => void,
  ) {
    this.mixer = new THREE.AnimationMixer(vrm.scene);
    this.loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
    this.mixer.addEventListener('finished', (event) => {
      const action = (event as { action: THREE.AnimationAction }).action;
      if (this.current?.action === action && !this.current.loop) {
        const finishedId = this.current.id;
        void this.returnToIdle().then(() => this.onAnimationFinished(finishedId));
      }
    });
  }

  async play(id: string, loop: boolean): Promise<void> {
    if (this.current?.id === id && this.current.loop === loop) {
      this.current.action.paused = false;
      return;
    }
    const version = ++this.requestVersion;
    const clip = await this.load(id);
    if (version !== this.requestVersion) return;
    const action = this.mixer.clipAction(clip);
    const previous = this.current?.action;
    action.reset();
    action.enabled = true;
    action.paused = false;
    action.setEffectiveWeight(1);
    action.setEffectiveTimeScale(1);
    action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    action.clampWhenFinished = false;
    if (previous && previous !== action) {
      action.crossFadeFrom(previous, CROSS_FADE_SECONDS, false);
      window.setTimeout(() => {
        if (this.current?.action !== previous) previous.stop();
      }, Math.ceil(CROSS_FADE_SECONDS * 1000) + 34);
    } else {
      action.fadeIn(CROSS_FADE_SECONDS);
    }
    action.play();
    this.current = { id, action, loop };
  }

  pause(): void {
    if (this.current) this.current.action.paused = !this.current.action.paused;
  }

  async returnToIdle(): Promise<void> {
    await this.play(this.idleIds.includes(DEFAULT_IDLE_ANIMATION) ? DEFAULT_IDLE_ANIMATION : this.idleIds[0] ?? DEFAULT_IDLE_ANIMATION, true);
  }

  isIdleLoop(): boolean {
    return Boolean(this.current?.loop && this.current.id.startsWith('idle/'));
  }

  async preload(ids: string[]): Promise<void> {
    await Promise.all(ids.map((id) => this.load(id).catch((error: unknown) => {
      console.warn(`[YLW] Essential animation preload failed for ${id}.`, error);
    })));
  }

  async validateAll(ids: string[]): Promise<string[]> {
    const failures: string[] = [];
    for (const id of ids) {
      try {
        const clip = await this.load(id);
        const action = this.mixer.clipAction(clip);
        action.reset().setLoop(THREE.LoopOnce, 1).play();
        this.mixer.update(1 / 60);
        action.stop();
        console.info(`[YLW] VRMA validated on Observer: ${id}`);
      } catch (error) {
        failures.push(`${id}: ${error instanceof Error ? error.message : 'unknown loading error'}`);
      }
    }
    this.mixer.stopAllAction();
    this.current = null;
    return failures;
  }

  update(delta: number): void {
    this.mixer.update(delta);
  }

  dispose(): void {
    this.requestVersion += 1;
    this.mixer.stopAllAction();
    for (const clip of this.clips.values()) this.mixer.uncacheClip(clip);
    this.clips.clear();
    this.pending.clear();
  }

  private load(id: string): Promise<THREE.AnimationClip> {
    const cached = this.clips.get(id);
    if (cached) return Promise.resolve(cached);
    const activeRequest = this.pending.get(id);
    if (activeRequest) return activeRequest;
    const request = this.loader.loadAsync(`ylw-animation://asset/?id=${encodeURIComponent(id)}`).then((gltf) => {
      const animation = (gltf.userData.vrmAnimations as VRMAnimation[] | undefined)?.[0];
      if (!animation) throw new Error(`Animation '${id}' did not contain VRMC_vrm_animation data.`);
      const clip = removeHorizontalRootMotion(createVRMAnimationClip(animation, this.vrm), this.vrm);
      this.clips.set(id, clip);
      this.pending.delete(id);
      return clip;
    }).catch((error: unknown) => {
      this.pending.delete(id);
      throw error;
    });
    this.pending.set(id, request);
    return request;
  }
}

/** Desktop X movement comes from BrowserWindow; retain any vertical hip motion only. */
function removeHorizontalRootMotion(clip: THREE.AnimationClip, vrm: VRM): THREE.AnimationClip {
  const hips = vrm.humanoid?.getNormalizedBoneNode('hips');
  if (!hips) return clip;
  const trackName = `${hips.uuid}.position`;
  const rootScaleTrack = `${vrm.scene.uuid}.scale`;
  const tracks = clip.tracks.flatMap((track) => {
    // The stage owns the global character scale. A malformed animation must
    // never be able to zoom the entire avatar through a root scale track.
    if (track.name === rootScaleTrack) return [];
    if (track.name !== trackName || !(track instanceof THREE.VectorKeyframeTrack)) return track;
    const result = track.clone() as THREE.VectorKeyframeTrack;
    for (let index = 0; index < result.values.length; index += 3) {
      result.values[index] = hips.position.x;
      result.values[index + 2] = hips.position.z;
    }
    return result;
  });
  return new THREE.AnimationClip(clip.name, clip.duration, tracks, clip.blendMode);
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((item) => {
    const meshItem = item as THREE.Mesh;
    meshItem.geometry?.dispose();
    const materials = Array.isArray(meshItem.material) ? meshItem.material : [meshItem.material];
    materials.forEach((material) => material?.dispose());
  });
  root.removeFromParent();
}
