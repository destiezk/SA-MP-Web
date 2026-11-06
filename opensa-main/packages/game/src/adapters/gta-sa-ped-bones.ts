import { Bone, Matrix4, type Object3D } from 'three';

/** SA-MP attachment enums (omp_object.inc) → GTA eBoneTag.h HAnim IDs.
 * SA-MP's spine attachment uses the upper spine/SPINE1 (3), not the lower spine (2). */
export const SAMP_PED_BONES: ReadonlyMap<number, number> = new Map([
  [1, 3],
  [2, 5],
  [3, 32],
  [4, 22],
  [5, 34],
  [6, 24],
  [7, 41],
  [8, 51],
  [9, 43],
  [10, 53],
  [11, 52],
  [12, 42],
  [13, 33],
  [14, 23],
  [15, 31],
  [16, 21],
  [17, 4],
  [18, 8],
]);

const bonesByRoot = new WeakMap<Object3D, Map<number, Bone>>();

/** Actual animated bone basis in Three SCENE WORLD space, including all ancestor transforms.
 * No axis conversion, bind-pose inverse, approximate names or skeleton-array indices are used.
 * Caller supplies the actual loaded ped root; a skin replacement must supply its new root.
 * Null means unsupported/missing bone, unloaded/hidden ped, or non-finite transform. */
export function resolvePedBoneWorldMatrix(root: null | Object3D, boneId: number, out = new Matrix4()): Matrix4 | null {
  const nativeId = SAMP_PED_BONES.get(boneId);
  if (!root || nativeId === undefined) return null;
  for (let ancestor: null | Object3D = root; ancestor; ancestor = ancestor.parent) if (!ancestor.visible) return null;
  let bones = bonesByRoot.get(root);
  if (!bones) {
    bones = new Map();
    root.traverse((node) => {
      if (node instanceof Bone && Number.isInteger(node.userData.hanimId))
        bones!.set(node.userData.hanimId as number, node as Bone);
    });
    bonesByRoot.set(root, bones);
  }
  const bone = bones.get(nativeId);
  if (!bone) {
    bonesByRoot.delete(root);

    return null;
  }
  // Cached roots can be wrappers; refuse an old bone after their model subtree was replaced.
  let ancestor: null | Object3D = bone;
  while (ancestor && ancestor !== root) {
    if (!ancestor.visible) return null;
    ancestor = ancestor.parent;
  }
  if (ancestor !== root) {
    bonesByRoot.delete(root);

    return resolvePedBoneWorldMatrix(root, boneId, out);
  }
  bone.updateWorldMatrix(true, false);

  return bone.matrixWorld.elements.every(Number.isFinite) ? out.copy(bone.matrixWorld) : null;
}
