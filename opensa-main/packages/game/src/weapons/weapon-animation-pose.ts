import {
  type AnimationAction,
  type AnimationClip,
  AnimationMixer,
  Bone,
  Group,
  type Quaternion,
  type Vector3,
} from 'three';

interface Binding {
  base: Quaternion | Vector3;
  live: Bone;
  property: Property;
}
type Property = 'position' | 'quaternion' | 'scale';

/** Samples a partial pose away from the locomotion mixer, then applies its local properties explicitly. */
export class WeaponAnimationPose {
  private action: AnimationAction | null = null;
  private readonly bindings: Binding[] = [];
  private readonly mixer: AnimationMixer;
  private readonly root = new Group();
  private readonly shadows = new Map<string, Bone>();

  constructor(private readonly bones: ReadonlyMap<string, Bone>) {
    for (const [name, bone] of bones) {
      const shadow = new Bone();
      shadow.name = name;
      shadow.position.copy(bone.position);
      shadow.quaternion.copy(bone.quaternion);
      shadow.scale.copy(bone.scale);
      this.root.add(shadow);
      this.shadows.set(name, shadow);
    }
    this.mixer = new AnimationMixer(this.root);
  }

  dispose(): void {
    this.restore();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
    this.shadows.clear();
  }

  /** Restore the previous base pose before its mixer's cached properties are evaluated again. */
  restore(): void {
    for (const binding of this.bindings) copyProperty(binding.live, binding.property, binding.base);
    this.bindings.length = 0;
  }

  sample(clip: AnimationClip, time: number): void {
    if (this.action?.getClip() !== clip) {
      this.action?.stop();
      this.action = this.mixer.clipAction(clip);
      this.action.reset().play();
      this.action.paused = true;
    }
    this.action.time = time;
    this.mixer.update(0);
    for (const track of clip.tracks) {
      const dot = track.name.lastIndexOf('.');
      const name = track.name.slice(0, dot);
      const property = track.name.slice(dot + 1);
      if (property !== 'position' && property !== 'quaternion' && property !== 'scale') continue;
      const live = this.bones.get(name);
      const shadow = this.shadows.get(name);
      if (!live || !shadow) continue;
      this.bindings.push({ base: live[property].clone(), live, property });
      copyProperty(live, property, shadow[property]);
    }
  }
}

function copyProperty(bone: Bone, property: Property, value: Quaternion | Vector3): void {
  if (property === 'quaternion') bone.quaternion.copy(value as Quaternion);
  else bone[property].copy(value);
}
