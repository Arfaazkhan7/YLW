import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM, type VRMHumanBoneName } from '@pixiv/three-vrm';
import {
  VRMAnimationLoaderPlugin,
  createVRMAnimationClip,
  type VRMAnimation,
} from '@pixiv/three-vrm-animation';

interface AvatarStageProps {
  avatarUrl: string | null;
  scale: number;
  hovered: boolean;
  walkState: WalkState;
  idleAnimationIds: string[];
  animationIds: string[];
  animationCommand: AvatarAnimationCommand | null;
  onAvatarError: (message: string) => void;
}

export type AvatarAnimationCommand =
  | { token: number; kind: 'play'; id: string; loop: boolean }
  | { token: number; kind: 'pause' }
  | { token: number; kind: 'stop' };

interface AnimatedAvatar {
  root: THREE.Object3D;
  update: (elapsed: number, delta: number) => void;
  react?: () => void;
  play?: (id: string, loop: boolean) => Promise<void>;
  pause?: () => void;
  returnToIdle?: () => Promise<void>;
  dispose?: () => void;
}

const SKIN = 0xf4b28f;
const HAIR = 0x3a1d18;
const HAIR_LIGHT = 0x603021;
const SWEATER = 0xfff4ee;
const DENIM = 0x9aabba;
// The repaired albedo is a calibrated frontal projection. This is the widest
// full-body shoulder turn that keeps its unprojected rear geometry hidden.
const TEXTURE_SAFE_TURN_ANGLE = Math.PI / 24;

export function AvatarStage({ avatarUrl, scale, hovered, walkState, idleAnimationIds, animationIds, animationCommand, onAvatarError }: AvatarStageProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const walkStateRef = useRef<WalkState>(walkState);
  const idleAnimationIdsRef = useRef<string[]>(idleAnimationIds);
  const animationIdsRef = useRef<string[]>(animationIds);
  const animationCommandRef = useRef<AvatarAnimationCommand | null>(animationCommand);
  walkStateRef.current = walkState;
  idleAnimationIdsRef.current = idleAnimationIds;
  animationIdsRef.current = animationIds;
  animationCommandRef.current = animationCommand;
  const stateRef = useRef<{
    host: THREE.Group;
    active: AnimatedAvatar | null;
    renderer: THREE.WebGLRenderer;
  } | null>(null);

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
    // The albedo is baked from the approved Blender preview.  Do not apply a
    // second filmic curve in Electron or the calibrated texture will shift.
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
    // The reconstructed VRM is mandatory. The legacy procedural avatar remains
    // in the source tree only as a recoverable development asset; it is never
    // instantiated as a loading or error fallback.
    const runtime = { host, active: null as AnimatedAvatar | null, renderer };
    stateRef.current = runtime;

    const resize = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      // BrowserWindow position changes can produce redundant layout observer
      // notifications. Reallocating the WebGL drawing buffer for an unchanged
      // size clears a transparent canvas for a frame and looks like a blink.
      if (!width || !height || (width === renderedWidth && height === renderedHeight)) return;
      renderedWidth = width;
      renderedHeight = height;
      const viewHeight = 10.3;
      const aspect = width / height;
      camera.left = -(viewHeight * aspect) / 2;
      camera.right = (viewHeight * aspect) / 2;
      camera.top = viewHeight / 2;
      camera.bottom = -viewHeight / 2;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    };
    const resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(element);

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
    const draw = (now: number) => {
      const delta = Math.min((now - previous) / 1000, 0.08);
      previous = now;
      const active = runtime.active;
      // A transparent Electron window can transiently report `hidden` while
      // its bounds are changing. Continue drawing so walking never produces
      // a blank companion window.
      if (active && !contextLost) {
        active.update(now / 1000, delta);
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
    state.host.scale.setScalar(scale);
  }, [scale]);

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
    void loadObserverVrm(avatarUrl, idleAnimationIdsRef.current, animationIdsRef.current)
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

function createYlwAvatar(): AnimatedAvatar {
  const root = new THREE.Group();
  root.name = 'YLW Original Procedural 3D Avatar';
  root.rotation.y = -0.05;

  const skin = standard(SKIN, 0.65, 0.08);
  const hair = standard(HAIR, 0.76, 0.04);
  const hairLight = standard(HAIR_LIGHT, 0.72, 0.04);
  const sweater = standard(SWEATER, 0.9, 0.03);
  const denim = standard(DENIM, 0.82, 0.05);
  const shoe = standard(0xfffaf7, 0.78, 0.06);
  const dark = standard(0x281719, 0.55, 0.1);

  // The hierarchy deliberately mirrors a small humanoid rig so arms, head and legs can be animated independently.
  const hips = new THREE.Group();
  hips.name = 'hips';
  hips.position.y = -0.45;
  root.add(hips);

  const torso = new THREE.Group();
  torso.name = 'spine';
  torso.position.y = 0.55;
  hips.add(torso);
  const sweaterBody = mesh(new RoundedBoxGeometry(1.72, 1.22, 0.7, 7, 0.19), sweater, [0, 0, 0]);
  torso.add(sweaterBody);
  const hem = mesh(new THREE.TorusGeometry(0.71, 0.055, 10, 32), standard(0xf0d8d0, 0.86), [0, -0.59, 0.01], [Math.PI / 2, 0, 0]);
  hem.scale.x = 1.12;
  torso.add(hem);
  torso.add(heartBadge(dark));

  const neck = mesh(new THREE.CylinderGeometry(0.24, 0.25, 0.26, 16), skin, [0, 0.78, 0]);
  torso.add(neck);

  const head = new THREE.Group();
  head.name = 'head';
  head.position.y = 1.58;
  torso.add(head);
  const face = mesh(new THREE.SphereGeometry(0.98, 32, 24), skin, [0, 0.1, 0.13]);
  face.scale.set(1, 1.08, 0.8);
  head.add(face);

  // Dense cap and individual tube locks keep the characteristic long brown hair visible from every side.
  const cap = mesh(new THREE.SphereGeometry(1.02, 32, 24, 0, Math.PI * 2, 0, Math.PI * 0.66), hair, [0, 0.29, -0.02]);
  cap.scale.set(1.03, 1.03, 0.92);
  head.add(cap);
  addHairLocks(head, hair, hairLight);
  addFringe(head, hair);
  addFace(head, dark, skin);
  addBow(head, sweater);

  const leftArm = arm(sweater, skin, -1, 0.45);
  leftArm.position.set(-0.92, 0.34, 0);
  leftArm.rotation.z = 0.82;
  torso.add(leftArm);
  const rightArm = arm(sweater, skin, 1, 0.45);
  rightArm.position.set(0.92, 0.34, 0);
  rightArm.rotation.z = -0.82;
  torso.add(rightArm);

  const leftLeg = leg(denim, shoe);
  leftLeg.position.set(-0.43, -0.42, 0);
  leftLeg.rotation.z = 0.06;
  hips.add(leftLeg);
  const rightLeg = leg(denim, shoe);
  rightLeg.position.set(0.43, -0.42, 0);
  rightLeg.rotation.z = -0.06;
  hips.add(rightLeg);

  let reactionUntil = 0;
  const eyes = head.userData.eyes as THREE.Group[];
  const bodyBase = root.scale.clone();
  return {
    root,
    react: () => { reactionUntil = performance.now() + 560; },
    update: (elapsed) => {
      const blinkPhase = elapsed % 4.8;
      const blink = blinkPhase < 0.13 ? 0.12 + blinkPhase * 5.8 : blinkPhase < 0.22 ? 0.65 : 1;
      eyes.forEach((eye) => { eye.scale.y = blink; });
      torso.scale.y = 1 + Math.sin(elapsed * 2.15) * 0.012;
      head.rotation.z = Math.sin(elapsed * 1.3) * 0.018;
      root.rotation.y = -0.05 + Math.sin(elapsed * 0.72) * 0.028;
      const hoverLift = root.userData.ylwHovered ? 0.09 : 0;
      root.position.y += (hoverLift - root.position.y) * 0.12;
      const remaining = reactionUntil - performance.now();
      const pulse = remaining > 0 ? 1 + Math.sin((1 - remaining / 560) * Math.PI) * 0.09 : 1;
      root.scale.copy(bodyBase).multiplyScalar(pulse);
    },
  };
}

function arm(sleeveMaterial: THREE.Material, skinMaterial: THREE.Material, side: number, _length: number): THREE.Group {
  const group = new THREE.Group();
  group.name = side < 0 ? 'leftUpperArm' : 'rightUpperArm';
  const sleeve = mesh(new THREE.CapsuleGeometry(0.27, 0.68, 7, 14), sleeveMaterial, [0, 0.33, 0]);
  group.add(sleeve);
  const hand = mesh(new THREE.SphereGeometry(0.3, 18, 14), skinMaterial, [0, 0.88, 0.03]);
  hand.scale.set(0.88, 1, 0.78);
  group.add(hand);
  return group;
}

function leg(denimMaterial: THREE.Material, shoeMaterial: THREE.Material): THREE.Group {
  const group = new THREE.Group();
  group.name = 'upperLeg';
  const trouser = mesh(new THREE.CapsuleGeometry(0.37, 1.32, 7, 16), denimMaterial, [0, -0.6, 0]);
  trouser.scale.z = 0.82;
  group.add(trouser);
  const cuff = mesh(new THREE.TorusGeometry(0.34, 0.055, 8, 24), standard(0x8298aa, 0.82), [0, -1.28, 0], [Math.PI / 2, 0, 0]);
  cuff.scale.z = 0.84;
  group.add(cuff);
  const footwear = mesh(new RoundedBoxGeometry(0.78, 0.34, 0.95, 6, 0.17), shoeMaterial, [0, -1.55, 0.17]);
  group.add(footwear);
  return group;
}

function addFace(head: THREE.Group, dark: THREE.Material, skin: THREE.Material): void {
  const eyes: THREE.Group[] = [];
  [-0.36, 0.36].forEach((x) => {
    const eye = new THREE.Group();
    eye.position.set(x, 0.2, 0.81);
    const white = mesh(new THREE.SphereGeometry(0.29, 20, 16), standard(0xfffcf8, 0.3), [0, 0, 0]);
    white.scale.set(0.92, 1.12, 0.25);
    const iris = mesh(new THREE.SphereGeometry(0.18, 18, 14), standard(0x553025, 0.48), [0, -0.01, 0.22]);
    iris.scale.z = 0.28;
    const pupil = mesh(new THREE.SphereGeometry(0.095, 16, 12), standard(0x160d0c, 0.35), [0, -0.005, 0.275]);
    pupil.scale.z = 0.24;
    const glint = mesh(new THREE.SphereGeometry(0.042, 10, 8), standard(0xffffff, 0.25), [-0.045, 0.06, 0.31]);
    glint.scale.z = 0.2;
    eye.add(white, iris, pupil, glint);
    head.add(eye);
    eyes.push(eye);
    const brow = mesh(new THREE.CapsuleGeometry(0.035, 0.23, 4, 8), dark, [x, 0.59, 0.81], [0, 0, x < 0 ? -1.36 : 1.36]);
    head.add(brow);
  });
  const mouth = mesh(new THREE.SphereGeometry(0.2, 18, 12), standard(0xd9706d, 0.45), [0, -0.34, 0.84]);
  mouth.scale.set(1.1, 0.74, 0.22);
  head.add(mouth);
  [-0.57, 0.57].forEach((x) => {
    const blush = mesh(new THREE.SphereGeometry(0.15, 14, 10), standard(0xef8d83, 0.65), [x, -0.15, 0.75]);
    blush.scale.set(1.45, 0.36, 0.1);
    head.add(blush);
    const pearl = mesh(new THREE.SphereGeometry(0.075, 12, 10), standard(0xffffff, 0.22), [x * 1.45, -0.08, 0.55]);
    head.add(pearl);
  });
  head.userData.eyes = eyes;
  void skin;
}

function addHairLocks(head: THREE.Group, hair: THREE.Material, highlight: THREE.Material): void {
  const points = [-0.82, -0.62, -0.42, 0.42, 0.62, 0.82];
  points.forEach((x, index) => {
    const direction = Math.sign(x);
    const outer = Math.abs(x) > 0.7;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(x * 0.78, 0.52, -0.1),
      new THREE.Vector3(x * 1.22, -0.12, 0.02),
      new THREE.Vector3(x * (outer ? 1.27 : 0.95), -1.1, -0.04),
      new THREE.Vector3(x * (outer ? 0.82 : 1.1), -1.78 + (index % 2) * 0.25, 0.04),
    ]);
    const lock = mesh(new THREE.TubeGeometry(curve, 24, outer ? 0.14 : 0.12, 10, false), hair);
    head.add(lock);
    if (index % 2 === 0) {
      const shineCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(x * 0.75 + direction * 0.06, 0.4, 0.12),
        new THREE.Vector3(x * 1.05 + direction * 0.07, -0.5, 0.16),
        new THREE.Vector3(x * 0.93 + direction * 0.04, -1.15, 0.16),
      ]);
      head.add(mesh(new THREE.TubeGeometry(shineCurve, 16, 0.018, 6, false), highlight));
    }
  });
  const back = mesh(new THREE.SphereGeometry(1.02, 28, 20), hair, [0, -0.25, -0.2]);
  back.scale.set(1.05, 1.65, 0.78);
  head.add(back);
}

function addFringe(head: THREE.Group, hair: THREE.Material): void {
  [-0.55, -0.25, 0.05, 0.35, 0.58].forEach((x, index) => {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(x * 0.9, 0.85, 0.46),
      new THREE.Vector3(x * 1.05, 0.53, 0.79),
      new THREE.Vector3(x * 0.72 + (index - 2) * 0.04, 0.33, 0.86),
    ]);
    head.add(mesh(new THREE.TubeGeometry(curve, 16, 0.115, 8, false), hair));
  });
}

function addBow(head: THREE.Group, material: THREE.Material): void {
  const bow = new THREE.Group();
  bow.name = 'white hair bow';
  bow.position.set(0.76, 0.48, 0.53);
  const left = mesh(new THREE.SphereGeometry(0.28, 16, 12), material, [-0.22, 0.04, 0]);
  left.scale.set(1.25, 0.72, 0.48);
  const right = mesh(new THREE.SphereGeometry(0.28, 16, 12), material, [0.22, 0.04, 0]);
  right.scale.set(1.25, 0.72, 0.48);
  const knot = mesh(new THREE.SphereGeometry(0.13, 14, 10), standard(0xf2dbcf, 0.75), [0, 0.02, 0.12]);
  bow.add(left, right, knot);
  head.add(bow);
}

function heartBadge(material: THREE.Material): THREE.Mesh {
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.13);
  shape.bezierCurveTo(-0.34, -0.35, -0.43, 0.07, -0.2, 0.18);
  shape.bezierCurveTo(-0.07, 0.25, 0, 0.12, 0, 0.06);
  shape.bezierCurveTo(0, 0.12, 0.07, 0.25, 0.2, 0.18);
  shape.bezierCurveTo(0.43, 0.07, 0.34, -0.35, 0, -0.13);
  const badge = mesh(new THREE.ShapeGeometry(shape), material, [0, 0.02, 0.361]);
  badge.scale.set(0.45, 0.45, 0.45);
  return badge;
}

function mesh(geometry: THREE.BufferGeometry, material: THREE.Material, position?: [number, number, number], rotation?: [number, number, number]): THREE.Mesh {
  const item = new THREE.Mesh(geometry, material);
  if (position) item.position.set(...position);
  if (rotation) item.rotation.set(...rotation);
  return item;
}

function standard(color: THREE.ColorRepresentation, roughness = 0.75, metalness = 0.02): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness });
}

const DEFAULT_IDLE_ANIMATION = 'idle/happy-idle.vrma';
const WALK_ANIMATION = 'moves/walk.vrma';
const CROSS_FADE_SECONDS = 0.26;

/**
 * The Observer runtime is deliberately separate from the old temporary rig.
 * It leaves imported materials and geometry alone and maps downloaded VRMA
 * clips onto Observer's humanoid through three-vrm-animation.
 */
async function loadObserverVrm(url: string, idleAnimationIds: string[], animationIds: string[]): Promise<AnimatedAvatar> {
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
  const player = new VrmAnimationPlayer(vrm, idleAnimationIds);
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
  let reactionUntil = 0;
  let nextIdleVariation = performance.now() + idleDelay();

  return {
    root: turnRoot,
    play: (id, loop) => player.play(id, loop),
    pause: () => player.pause(),
    returnToIdle: () => player.returnToIdle(),
    react: () => {
      reactionUntil = performance.now() + 460;
      void player.play('reaction/clap.vrma', false);
    },
    update: (_elapsed, delta) => {
      const walkState = turnRoot.userData.ylwWalkState as WalkState | undefined;
      const direction = walkState?.direction;
      const yaw = direction === 'LEFT' ? -Math.PI / 2 : direction === 'RIGHT' ? Math.PI / 2 : 0;
      targetFacing.copy(facing).multiply(new THREE.Quaternion().setFromAxisAngle(up, yaw));
      turnRoot.quaternion.slerp(targetFacing, 1 - Math.exp(-delta * 9));

      if (
        walkState?.phase === 'TURNING'
        && direction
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
      if (walkState?.phase === 'IDLE' && player.isIdleLoop() && performance.now() >= nextIdleVariation) {
        const choices = idleAnimationIds.length ? idleAnimationIds : [DEFAULT_IDLE_ANIMATION];
        void player.play(choices[Math.floor(Math.random() * choices.length)], true);
        nextIdleVariation = performance.now() + idleDelay();
      }

      // Observer has no standard expression shape keys. This optional, tiny
      // root pulse is purely a body-level acknowledgement and never edits the asset.
      const remaining = reactionUntil - performance.now();
      const pulse = remaining > 0 ? 1 + Math.sin((1 - remaining / 460) * Math.PI) * 0.018 : 1;
      turnRoot.scale.setScalar(pulse);
      const hoverLift = turnRoot.userData.ylwHovered ? 0.055 : 0;
      vrm.scene.position.y += (baseY + hoverLift - vrm.scene.position.y) * Math.min(1, delta * 9);
      player.update(delta);
      vrm.update(delta);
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

  constructor(private readonly vrm: VRM, private readonly idleIds: string[]) {
    this.mixer = new THREE.AnimationMixer(vrm.scene);
    this.loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
    this.mixer.addEventListener('finished', (event) => {
      const action = (event as { action: THREE.AnimationAction }).action;
      if (this.current?.action === action && !this.current.loop) void this.returnToIdle();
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
  const tracks = clip.tracks.map((track) => {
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

function idleDelay(): number {
  return 28000 + Math.random() * 27000;
}

async function loadVrm(url: string, renderer: THREE.WebGLRenderer): Promise<AnimatedAvatar> {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.loadAsync(url);
  const vrm = gltf.userData.vrm as VRM | undefined;
  if (!vrm) throw new Error('This file did not contain a readable VRM 0.x or VRM 1.0 avatar.');
  // VRM 1.0 uses glTF coordinates as-is. Rotating every avatar as VRM 0.x
  // invalidates its calibrated presentation and can expose masked geometry.
  if (vrm.meta?.metaVersion === '0') VRMUtils.rotateVRM0(vrm);
  configureVrmMaterials(vrm.scene, renderer);
  const box = new THREE.Box3().setFromObject(vrm.scene);
  const height = box.max.y - box.min.y;
  if (!Number.isFinite(height) || height < 0.01) throw new Error('The imported VRM has no visible geometry.');
  const targetHeight = 5.25;
  vrm.scene.scale.setScalar(targetHeight / height);
  const positioned = new THREE.Box3().setFromObject(vrm.scene);
  vrm.scene.position.y = -2.35 - positioned.min.y;
  const baseY = vrm.scene.position.y;
  // The calibrated renderer view faces the avatar's +Z front. A separate
  // pivot preserves that approved front orientation while allowing the entire
  // body (not just the head) to turn toward desktop movement.
  const turnRoot = new THREE.Group();
  turnRoot.name = 'YLW full-body locomotion pivot';
  turnRoot.add(vrm.scene);
  const frontFacing = new THREE.Quaternion();
  const targetFacing = new THREE.Quaternion();
  const upAxis = new THREE.Vector3(0, 1, 0);
  let acknowledgedTurn = -1;
  const staticValidation = new URLSearchParams(window.location.search).get('staticAvatar') === '1';
  let reactionUntil = 0;
  const baseScale = vrm.scene.scale.clone();
  const bones = getHumanoidBones(vrm);
  const restRotations = new Map<THREE.Object3D, THREE.Euler>();
  Object.values(bones).forEach((bone) => { if (bone) restRotations.set(bone, bone.rotation.clone()); });
  const blink = createBlinkController();
  vrm.expressionManager?.setValue('blink', 0);
  return {
    root: turnRoot,
    react: () => { reactionUntil = performance.now() + 560; },
    update: (elapsed, delta) => {
      // `?staticAvatar=1` is a development-only visual acceptance mode. It
      // leaves skinning, expressions, spring bones, and hover motion untouched
      // so the exported rest pose can be verified before animation is enabled.
      if (staticValidation) return;
      const walkState = turnRoot.userData.ylwWalkState as WalkState | undefined;
      const isWalking = walkState?.phase === 'WALKING';
      const direction = walkState?.direction;
      const walkDirection = direction === 'LEFT' ? -1 : 1;
      // The avatar's calibrated front is its current zero-yaw pose. Use a
      // quaternion rather than Euler assignment so a reversal takes the
      // shortest smooth route and never snaps or mirrors the character.
      const targetYaw = direction === 'LEFT' ? -TEXTURE_SAFE_TURN_ANGLE : direction === 'RIGHT' ? TEXTURE_SAFE_TURN_ANGLE : 0;
      targetFacing.copy(frontFacing).multiply(new THREE.Quaternion().setFromAxisAngle(upAxis, targetYaw));
      // With the texture-safe shoulder angle this reaches the completion
      // tolerance in roughly 350 ms, and the main process proceeds only when
      // that geometric condition is met.
      turnRoot.quaternion.slerp(targetFacing, 1 - Math.exp(-delta * 7));
      if (
        walkState?.phase === 'TURNING'
        && direction
        && acknowledgedTurn !== walkState.sequence
        && turnRoot.quaternion.angleTo(targetFacing) < 0.012
      ) {
        acknowledgedTurn = walkState.sequence;
        window.ylw.avatar.turnComplete(walkState.sequence);
      }
      const phase = elapsed * 7.2;
      // Blink is independent of locomotion. Idle eyes are always fully open
      // (weight 0); the controller briefly moves 0 -> 1 -> 0 at randomized intervals.
      vrm.expressionManager?.setValue('blink', blink.update(delta));
      applyHumanoidPose(bones, restRotations, isWalking, walkDirection, phase, delta);
      const hoverLift = turnRoot.userData.ylwHovered ? 0.09 : 0;
      const walkBounce = isWalking ? Math.abs(Math.sin(phase)) * 0.025 : 0;
      vrm.scene.position.y += (baseY + hoverLift + walkBounce - vrm.scene.position.y) * Math.min(1, delta * 9);
      const remaining = reactionUntil - performance.now();
      const pulse = remaining > 0 ? 1 + Math.sin((1 - remaining / 560) * Math.PI) * 0.045 : 1;
      vrm.scene.scale.copy(baseScale).multiplyScalar(pulse);
      vrm.expressionManager?.setValue('happy', remaining > 0 ? 0.35 : 0);
      // The repaired avatar has a stable static rig but its exported
      // constraint/spring-bone simulation is not suitable for runtime. Apply
      // only facial morphs; the mapped raw humanoid bones below are animated
      // directly and need no secondary physics update.
      vrm.expressionManager?.update();
    },
  };
}

type HumanoidBones = Partial<Record<VRMHumanBoneName, THREE.Object3D>>;

function getHumanoidBones(vrm: VRM): HumanoidBones {
  const names: VRMHumanBoneName[] = [
    'hips', 'spine', 'chest', 'neck', 'head',
    'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm',
    'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg',
    'leftFoot', 'rightFoot',
  ];
  return Object.fromEntries(names.map((name) => [name, vrm.humanoid?.getRawBoneNode(name)])) as HumanoidBones;
}

function createBlinkController() {
  let untilNext = 2.2 + Math.random() * 3.8;
  let progress = -1;
  const duration = 0.19;
  return {
    update(delta: number): number {
      if (progress < 0) {
        untilNext -= delta;
        if (untilNext > 0) return 0;
        progress = 0;
      }
      progress += delta / duration;
      if (progress >= 1) {
        progress = -1;
        untilNext = 2.5 + Math.random() * 4.5;
        return 0;
      }
      // A smooth closed peak, with open eyes at both ends of the blink.
      return Math.sin(progress * Math.PI);
    },
  };
}

function applyHumanoidPose(
  bones: HumanoidBones,
  rest: Map<THREE.Object3D, THREE.Euler>,
  walking: boolean,
  direction: number,
  phase: number,
  delta: number,
): void {
  const set = (name: VRMHumanBoneName, x = 0, y = 0, z = 0) => {
    const bone = bones[name];
    const base = bone && rest.get(bone);
    if (!bone || !base) return;
    const blend = Math.min(1, delta * 10);
    bone.rotation.x += (base.x + x - bone.rotation.x) * blend;
    bone.rotation.y += (base.y + y - bone.rotation.y) * blend;
    bone.rotation.z += (base.z + z - bone.rotation.z) * blend;
  };
  if (!walking) {
    set('spine', 0, 0, Math.sin(phase * 0.16) * 0.012);
    set('chest', 0, 0, Math.sin(phase * 0.16 + 0.4) * 0.01);
    set('neck', 0, 0, 0);
    set('head', 0, Math.sin(phase * 0.11) * 0.025, Math.sin(phase * 0.17) * 0.014);
    for (const name of ['leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm', 'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg', 'leftFoot', 'rightFoot'] as VRMHumanBoneName[]) set(name);
    return;
  }
  const stride = Math.sin(phase) * 0.44;
  const leftStride = stride;
  const rightStride = -stride;
  const knee = (value: number) => Math.max(0, -value) * 0.58;
  set('hips', 0, Math.sin(phase * 2) * 0.025, Math.sin(phase) * 0.035 * direction);
  set('spine', 0, 0, Math.sin(phase) * -0.035 * direction);
  set('chest', 0, 0, Math.sin(phase) * -0.025 * direction);
  set('neck', 0, 0, 0);
  set('head', Math.sin(phase * 2) * 0.018, Math.sin(phase) * 0.04 * direction, 0);
  set('leftUpperLeg', leftStride);
  set('rightUpperLeg', rightStride);
  set('leftLowerLeg', knee(leftStride));
  set('rightLowerLeg', knee(rightStride));
  set('leftFoot', Math.max(0, leftStride) * -0.22);
  set('rightFoot', Math.max(0, rightStride) * -0.22);
  set('leftUpperArm', -rightStride * 0.55);
  set('rightUpperArm', -leftStride * 0.55);
  set('leftLowerArm', 0.08 + Math.max(0, rightStride) * 0.18);
  set('rightLowerArm', 0.08 + Math.max(0, leftStride) * 0.18);
}

function configureVrmMaterials(root: THREE.Object3D, renderer: THREE.WebGLRenderer): void {
  root.traverse((item) => {
    const meshItem = item as THREE.Mesh;
    if (!meshItem.isMesh) return;
    meshItem.frustumCulled = true;
    const materials = Array.isArray(meshItem.material) ? meshItem.material : [meshItem.material];
    materials.forEach((material) => {
      if (!material) return;
      const standard = material as THREE.MeshStandardMaterial;
      const map = standard.map;
      if (map) {
        map.colorSpace = THREE.SRGBColorSpace;
        map.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
      }
      // Alpha is an intentional part of the front approval material: it hides
      // mesh regions that were never visible in the corrected reference. Use a
      // depth-writing cutout instead of blended layers to prevent z-fighting.
      if (standard.transparent) {
        standard.transparent = false;
        standard.alphaTest = Math.max(standard.alphaTest, 0.1);
        standard.depthWrite = true;
      }
      material.needsUpdate = true;
    });
  });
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
