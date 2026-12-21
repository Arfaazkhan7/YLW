import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm';
import { solveVrmArmReach } from '../electron/spatial/vrm-reach';

async function main(): Promise<void> {
  const status = document.querySelector<HTMLDivElement>('#status');
  if (!status) throw new Error('Reach smoke status element is missing.');
  const response = await fetch('/assets/avatar/Observer.vrm');
  if (!response.ok) throw new Error(`Observer asset request failed (${response.status}).`);
  const bytes = await response.arrayBuffer();
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.parseAsync(bytes, '/assets/avatar/');
  const vrm = gltf.userData.vrm as VRM | undefined;
  if (!vrm) throw new Error('Observer.vrm did not parse as a VRM.');
  if (vrm.meta?.metaVersion === '0') VRMUtils.rotateVRM0(vrm);

  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1);
  renderer.setSize(360, 485, false);
  renderer.setClearColor(0x000000, 0);
  document.body.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const viewHeight = 485 * (10.3 / 485);
  const viewWidth = viewHeight * (360 / 485);
  const camera = new THREE.OrthographicCamera(-viewWidth / 2, viewWidth / 2, viewHeight / 2, -viewHeight / 2, 0.1, 100);
  camera.position.set(0, 0.45, 10);
  camera.lookAt(0, 0.45, 0);
  scene.add(new THREE.HemisphereLight(0xffe4d5, 0x61768a, 2.6));
  const key = new THREE.DirectionalLight(0xffd6bd, 3.2);
  key.position.set(-4, 6, 7);
  scene.add(key);
  const initial = new THREE.Box3().setFromObject(vrm.scene);
  const height = initial.max.y - initial.min.y;
  if (!Number.isFinite(height) || height < 0.01) throw new Error('Observer rig has no usable height.');
  vrm.scene.scale.setScalar(5.25 / height);
  const scaled = new THREE.Box3().setFromObject(vrm.scene);
  vrm.scene.position.y = -2.35 - scaled.min.y;
  const root = new THREE.Group();
  root.position.set(0, 0.45, 0);
  root.rotation.y = Math.PI / 2;
  root.add(vrm.scene);
  scene.add(root);
  const upper = vrm.humanoid?.getRawBoneNode('rightUpperArm');
  const lower = vrm.humanoid?.getRawBoneNode('rightLowerArm');
  const hand = vrm.humanoid?.getRawBoneNode('rightHand');
  const indexTip = vrm.humanoid?.getRawBoneNode('rightIndexDistal');
  const leftUpper = vrm.humanoid?.getRawBoneNode('leftUpperArm');
  const leftLower = vrm.humanoid?.getRawBoneNode('leftLowerArm');
  const leftHand = vrm.humanoid?.getRawBoneNode('leftHand');
  const leftIndexTip = vrm.humanoid?.getRawBoneNode('leftIndexDistal');
  if (!upper || !lower || !hand || !indexTip || !leftUpper || !leftLower || !leftHand || !leftIndexTip) throw new Error('Observer rig is missing a left or right index-fingertip IK chain.');
  const unit = 10.3 / 485;
  const armChoices = [
    { upper, lower, hand, contact: indexTip },
    { upper: leftUpper, lower: leftLower, hand: leftHand, contact: leftIndexTip },
  ];
  const baseline = armChoices.flatMap((arm) => [arm.upper, arm.lower, arm.hand, arm.contact]).map((bone) => ({ bone, rotation: bone.quaternion.clone() }));
  const cases = [
    { direction: 'right', dx: 1, dy: 0, yaw: Math.PI / 2 },
    { direction: 'left', dx: -1, dy: 0, yaw: -Math.PI / 2 },
    { direction: 'down', dx: 0, dy: 1, yaw: 0 },
    { direction: 'up', dx: 0, dy: -1, yaw: Math.PI },
  ];
  const results = [];
  let visualPose: { targetScreen: { x: number; y: number }; arm: typeof armChoices[number] } | undefined;
  for (const scale of [0.7, 1, 1.35]) {
    for (const testCase of cases) {
      baseline.forEach(({ bone, rotation }) => bone.quaternion.copy(rotation));
      root.scale.setScalar(scale);
      root.rotation.y = testCase.yaw;
      root.updateMatrixWorld(true);
      const targetScreen = { x: 180 + testCase.dx * 36 * scale, y: 242.5 + testCase.dy * 36 * scale };
      const target = new THREE.Vector3((targetScreen.x - 180) * unit, 0.45 + (242.5 - targetScreen.y) * unit, 0);
      const localTargetX = target.clone().applyMatrix4(root.matrixWorld.clone().invert()).x;
      const arm = localTargetX < 0 ? armChoices[1] : armChoices[0];
      const shoulder = arm.upper.getWorldPosition(new THREE.Vector3());
      target.z = shoulder.z;
      let result: 'reached' | 'unreachable' | 'pending' = 'pending';
      let reachFrames = 0;
      for (let frame = 0; frame < 24; frame += 1) {
        reachFrames = frame + 1;
        result = solveVrmArmReach(arm.upper, arm.lower, arm.contact, target);
        root.updateMatrixWorld(true);
        if (result !== 'pending') break;
      }
      const projected = arm.contact.getWorldPosition(new THREE.Vector3()).project(camera);
      const contactScreen = { x: (projected.x + 1) * 180, y: (1 - projected.y) * 242.5 };
      const errorPixels = Math.hypot(contactScreen.x - targetScreen.x, contactScreen.y - targetScreen.y);
      results.push({ scale, direction: testCase.direction, result, reachFrames, errorPixels });
      if (scale === 1 && testCase.direction === 'right') visualPose = { targetScreen, arm };
    }
  }
  if (!visualPose) throw new Error('Observer reach cases did not produce the visual sample pose.');
  baseline.forEach(({ bone, rotation }) => bone.quaternion.copy(rotation));
  root.scale.setScalar(1);
  root.rotation.y = Math.PI / 2;
  root.updateMatrixWorld(true);
  const targetScreen = visualPose.targetScreen;
  const shoulder = visualPose.arm.upper.getWorldPosition(new THREE.Vector3());
  const target = new THREE.Vector3((targetScreen.x - 180) * unit, 0.45 + (242.5 - targetScreen.y) * unit, shoulder.z);
  let result: 'reached' | 'unreachable' | 'pending' = 'pending';
  let reachFrames = 0;
  for (let frame = 0; frame < 24; frame += 1) {
    reachFrames = frame + 1;
    result = solveVrmArmReach(visualPose.arm.upper, visualPose.arm.lower, visualPose.arm.contact, target);
    root.updateMatrixWorld(true);
    if (result !== 'pending') break;
  }
  const projected = hand.getWorldPosition(new THREE.Vector3()).project(camera);
  const handScreen = { x: (projected.x + 1) * 180, y: (1 - projected.y) * 242.5 };
  const indexProjected = visualPose.arm.contact.getWorldPosition(new THREE.Vector3()).project(camera);
  const indexScreen = { x: (indexProjected.x + 1) * 180, y: (1 - indexProjected.y) * 242.5 };
  const indexErrorPixels = Math.hypot(indexScreen.x - targetScreen.x, indexScreen.y - targetScreen.y);
  const marker = document.createElement('button');
  marker.id = 'embodied-reach-target';
  marker.type = 'button';
  marker.setAttribute('aria-label', 'Touch test target');
  marker.style.cssText = `position:absolute;left:${targetScreen.x - 10}px;top:${targetScreen.y - 10}px;width:20px;height:20px;padding:0;border:2px solid #4df3a3;border-radius:4px;background:#17212b;color:#fff;font:4px sans-serif;line-height:1;white-space:nowrap;overflow:hidden;box-sizing:border-box;z-index:1`;
  marker.addEventListener('click', () => {
    marker.textContent = 'Action verified';
    marker.setAttribute('aria-label', 'Action verified');
    marker.dataset.activated = 'true';
  }, { once: true });
  document.body.appendChild(marker);
  renderer.render(scene, camera);
  const report = { result, reachFrames, errorPixels: indexErrorPixels, handScreen, indexScreen, indexErrorPixels, targetScreen, arm: { upperLength: visualPose.arm.upper.getWorldPosition(new THREE.Vector3()).distanceTo(visualPose.arm.lower.getWorldPosition(new THREE.Vector3())), lowerLength: visualPose.arm.lower.getWorldPosition(new THREE.Vector3()).distanceTo(visualPose.arm.contact.getWorldPosition(new THREE.Vector3())) }, directionalScaleCases: results };
  const shoulderScreenNdc = visualPose.arm.upper.getWorldPosition(new THREE.Vector3()).project(camera);
  const shoulderScreen = { x: (shoulderScreenNdc.x + 1) * 180, y: (1 - shoulderScreenNdc.y) * 242.5 };
  Object.assign(report, { shoulderScreen, shoulderDistance: visualPose.arm.upper.getWorldPosition(new THREE.Vector3()).distanceTo(target), maxReach: report.arm.upperLength + report.arm.lowerLength });
  status.dataset.result = results.every((item) => item.result === 'reached' && item.errorPixels <= 3) && result === 'reached' && indexErrorPixels <= 3 ? 'reached' : 'failed';
  status.dataset.report = JSON.stringify(report);
  status.textContent = `${status.dataset.result}: projected index contact error ${indexErrorPixels.toFixed(2)} px`;
  (window as Window & { __reachSmoke?: unknown }).__reachSmoke = report;
}

void main().catch((error: unknown) => {
  const status = document.querySelector<HTMLDivElement>('#status');
  if (status) { status.dataset.result = 'failed'; status.textContent = error instanceof Error ? error.message : String(error); }
  console.error(error);
});
