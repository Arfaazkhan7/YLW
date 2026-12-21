const assert = require('node:assert/strict');
const THREE = require('three');
const { LocalInteractionController } = require('../dist-electron/spatial/interaction-controller.js');
const { approachSpacingForAvatarScale } = require('../dist-electron/spatial/coordinate-engine.js');
const { watchPointerInterference, watchUserInputInterference } = require('../dist-electron/spatial/user-interference.js');
const { solveVrmArmReach } = require('../dist-electron/spatial/vrm-reach.js');

async function run() {
  let point = { x: 500, y: 300 };
  let pointerTick;
  let intervalCancelled = false;
  let interferenceCount = 0;
  let observedMovement = 0;
  const stopWatchingPointer = watchPointerInterference(
    () => point,
    (movement) => { interferenceCount += 1; observedMovement = movement; },
    { schedule: (callback) => { pointerTick = callback; return 7; }, cancel: (handle) => { assert.equal(handle, 7); intervalCancelled = true; } },
  );
  point = { x: 503, y: 300 };
  pointerTick();
  assert.equal(interferenceCount, 0, 'Small pointer jitter should not cancel the approved action.');
  point = { x: 506, y: 300 };
  pointerTick();
  assert.equal(interferenceCount, 1, 'Clear user pointer movement should cancel the pending interaction.');
  assert.equal(observedMovement, 6);
  assert.equal(intervalCancelled, true, 'The interference watcher should stop after its first cancellation.');
  stopWatchingPointer();
  let stoppedWatcherCallback;
  let stoppedWatcherInterference = false;
  const stopBeforeNativeMouseAction = watchPointerInterference(
    () => point,
    () => { stoppedWatcherInterference = true; },
    { schedule: (callback) => { stoppedWatcherCallback = callback; return 8; }, cancel: (handle) => assert.equal(handle, 8) },
  );
  stopBeforeNativeMouseAction();
  point = { x: 540, y: 300 };
  stoppedWatcherCallback();
  assert.equal(stoppedWatcherInterference, false, 'The guard must ignore pointer movement after it is stopped before YLW-generated click/drag input.');
  let lastInputTick = 1200;
  let userInputPoll;
  let userInputCancels = 0;
  let userInputTimerStopped = false;
  const stopWatchingUserInput = await watchUserInputInterference(
    async () => lastInputTick,
    () => { userInputCancels += 1; },
    { intervalMs: 250, schedule: (callback) => { userInputPoll = callback; return 9; }, cancel: (handle) => { assert.equal(handle, 9); userInputTimerStopped = true; } },
  );
  lastInputTick = 1380;
  userInputPoll();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(userInputCancels, 1, 'A keyboard or stationary mouse action must cancel even when pointer coordinates stay fixed.');
  assert.equal(userInputTimerStopped, true, 'The user-input watcher must be disposed immediately on takeover.');
  stopWatchingUserInput();
  assert.equal(approachSpacingForAvatarScale(1), 36);
  assert.equal(approachSpacingForAvatarScale(0.7), 25.2);
  assert.equal(approachSpacingForAvatarScale(1.35), 48.6);

  const rig = new THREE.Group();
  const upperArm = new THREE.Group();
  const lowerArm = new THREE.Group();
  const hand = new THREE.Group();
  lowerArm.position.set(1, 0, 0);
  hand.position.set(1, 0, 0);
  rig.add(upperArm);
  upperArm.add(lowerArm);
  lowerArm.add(hand);
  const handTarget = new THREE.Vector3(0, 1.5, 0);
  let syntheticReach = 'pending';
  for (let frame = 0; frame < 24 && syntheticReach === 'pending'; frame += 1) syntheticReach = solveVrmArmReach(upperArm, lowerArm, hand, handTarget);
  assert.equal(syntheticReach, 'reached');
  assert.ok(hand.getWorldPosition(new THREE.Vector3()).distanceTo(handTarget) <= 0.055, 'The rig hand must reach the projected control point within the contact tolerance.');
  assert.equal(solveVrmArmReach(upperArm, lowerArm, hand, new THREE.Vector3(3, 0, 0)), 'unreachable', 'An out-of-range control must not be treated as contact.');

  const target = { id: 'handle:button:Continue', label: 'Continue', bounds: { x: 400, y: 220, width: 90, height: 32 }, source: 'uia', revision: 1 };
  const plan = { reachable: true, destination: { x: 320, y: 240 }, facingAngle: 0.7, distance: 100, displayId: 1, target };
  let requestedSpacing;
  const spatial = { planReach: (_observer, _target, spacing) => { requestedSpacing = spacing; return plan; } };
  const states = [];
  let received;
  const controller = new LocalInteractionController(spatial, (state) => states.push(state), async (destination, facingAngle, signal) => {
    received = { destination, facingAngle, signal };
    return true;
  });
  const abort = new AbortController();
  const result = await controller.approach('task-a:step-b', { x: 220, y: 240 }, target, abort.signal);
  assert.equal(result.phase, 'REACH_OR_GESTURE');
  assert.equal(requestedSpacing, 36, 'The default approach preserves a safe margin for the rig arm length.');
  assert.deepEqual(received.destination, plan.destination);
  assert.equal(received.facingAngle, plan.facingAngle);
  assert.equal(received.signal, abort.signal);
  assert.deepEqual(states.map((state) => state.phase), ['TARGET_DETECTION', 'TURN_TO_TARGET', 'WALK_TO_TARGET', 'ALIGN_WITH_TARGET', 'LOOK_AT_TARGET', 'REACH_OR_GESTURE']);

  const failedStates = [];
  const blocked = new LocalInteractionController(spatial, (state) => failedStates.push(state), async () => false);
  const blockedResult = await blocked.approach('task-c:step-d', { x: 220, y: 240 }, target, new AbortController().signal);
  assert.equal(blockedResult.phase, 'CANCELLED');
  assert.equal(failedStates.at(-1).phase, 'CANCELLED');

  const movingTargetStates = [];
  const movedOnce = { ...target, bounds: { ...target.bounds, x: 420 }, revision: 2 };
  let walkCount = 0;
  let refreshCount = 0;
  const moving = new LocalInteractionController(spatial, (state) => movingTargetStates.push(state), async () => { walkCount += 1; return true; });
  const stable = await moving.approachStableTarget(
    'task-e:step-f',
    () => ({ x: 220, y: 240 }),
    target,
    new AbortController().signal,
    async () => true,
    async () => { refreshCount += 1; return refreshCount === 1 ? movedOnce : movedOnce; },
  );
  assert.equal(stable.ok, true);
  assert.equal(stable.replans, 1);
  assert.equal(walkCount, 2, 'A shifted target must be approached again before continuing.');
  assert.equal(refreshCount, 2, 'The re-approach must be followed by a second fresh UIA read.');

  const edge = new LocalInteractionController(spatial, () => {}, async () => true);
  const edgeFallback = await edge.approachStableTarget(
    'task-edge:launcher',
    () => ({ x: 220, y: 240 }),
    target,
    new AbortController().signal,
    async () => false,
    async () => target,
    1,
    36,
    true,
  );
  assert.equal(edgeFallback.ok, true, 'A revalidated display-edge target may execute after the visible reach attempt when Windows occludes exact hand contact.');

  let repeatedMove = 0;
  const movingAgain = new LocalInteractionController(spatial, () => {}, async () => true);
  const unstable = await movingAgain.approachStableTarget(
    'task-g:step-h',
    () => ({ x: 220, y: 240 }),
    target,
    new AbortController().signal,
    async () => true,
    async () => ({ ...target, bounds: { ...target.bounds, x: 430 + repeatedMove++ * 10 }, revision: 3 + repeatedMove }),
  );
  assert.equal(unstable.ok, false);
  assert.equal(unstable.state.phase, 'CANCELLED', 'Repeated target movement must stop before the action handler.');
  console.log(JSON.stringify({ result: 'passed', choreography: states.map((state) => state.phase), proceduralArmReachedProjectedPoint: true, outOfRangeArmCancels: true, unreachableTargetCancelsBeforeAction: blockedResult.phase === 'CANCELLED', shiftedTargetReapproached: stable.replans === 1 && walkCount === 2, repeatedTargetMovementCancels: unstable.state.phase === 'CANCELLED', displayEdgeFallbackRevalidatesBeforeAction: edgeFallback.ok, userPointerInterferenceCancels: interferenceCount === 1, stationaryMouseOrKeyboardInterferenceCancels: userInputCancels === 1, actionExecuted: false }));
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
