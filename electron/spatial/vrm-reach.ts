import * as THREE from 'three';

export type ReachSolveResult = 'reached' | 'unreachable' | 'pending';

/** CCD reach for a two-joint VRM arm. Bone animation can still drive the rest of the rig. */
export function solveVrmArmReach(
  upperArm: THREE.Object3D,
  lowerArm: THREE.Object3D,
  contactPoint: THREE.Object3D,
  target: THREE.Vector3,
  tolerance = 0.055,
): ReachSolveResult {
  upperArm.updateWorldMatrix(true, true);
  const shoulder = upperArm.getWorldPosition(new THREE.Vector3());
  const elbow = lowerArm.getWorldPosition(new THREE.Vector3());
  const wrist = contactPoint.getWorldPosition(new THREE.Vector3());
  const upperLength = shoulder.distanceTo(elbow);
  const lowerLength = elbow.distanceTo(wrist);
  const reach = upperLength + lowerLength;
  const distance = shoulder.distanceTo(target);
  if (reach < 0.01 || distance > reach - tolerance || distance < Math.abs(upperLength - lowerLength) + tolerance) return 'unreachable';

  const joints = [lowerArm, upperArm];
  const maxStep = 0.18;
  // A window caption can sit near the desktop edge, leaving Observer's hand
  // much farther from the target than a taskbar control. Let the existing CCD
  // solver converge through several small, stable joint rotations before the
  // contact gate decides the target is unreachable.
  for (let iteration = 0; iteration < 16; iteration += 1) {
    contactPoint.updateWorldMatrix(true, false);
    if (contactPoint.getWorldPosition(new THREE.Vector3()).distanceTo(target) <= tolerance) return 'reached';
    for (const joint of joints) {
      const jointPosition = joint.getWorldPosition(new THREE.Vector3());
      const endPosition = contactPoint.getWorldPosition(new THREE.Vector3());
      const currentDirection = endPosition.sub(jointPosition).normalize();
      const targetDirection = target.clone().sub(jointPosition).normalize();
      if (currentDirection.lengthSq() < 1e-8 || targetDirection.lengthSq() < 1e-8) continue;
      const delta = new THREE.Quaternion().setFromUnitVectors(currentDirection, targetDirection);
      const angle = 2 * Math.acos(THREE.MathUtils.clamp(Math.abs(delta.w), -1, 1));
      if (angle < 1e-4) continue;
      if (angle > maxStep) delta.slerp(new THREE.Quaternion(), 1 - maxStep / angle);
      const worldRotation = joint.getWorldQuaternion(new THREE.Quaternion());
      const desiredWorldRotation = delta.multiply(worldRotation);
      if (joint.parent) {
        const parentRotation = joint.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
        joint.quaternion.copy(parentRotation.multiply(desiredWorldRotation));
      } else joint.quaternion.copy(desiredWorldRotation);
      upperArm.updateWorldMatrix(true, true);
    }
  }
  contactPoint.updateWorldMatrix(true, false);
  return contactPoint.getWorldPosition(new THREE.Vector3()).distanceTo(target) <= tolerance ? 'reached' : 'pending';
}
