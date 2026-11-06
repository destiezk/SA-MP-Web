import type { ActorEvent } from '@samp-web/client/samp-session.js';
import type { AnimationData, ShowActorForPlayer } from '@samp-web/netcode/index.js';

import { Group, type Object3D } from 'three';

import type { System } from '../../core/system';
import type { LoadedPed, RemotePedRig, RigPose } from './remote-ped-rig';

import { headingQuaternion, type WireVector3 } from './remote-vehicle';

/** A tracked actor: RPC 171's state kept current by the later move/turn/health/anim RPCs, plus its scene wrapper. */
export interface ActorRecord {
  /** SA heading in DEGREES (the wire unit). */
  readonly angle: number;
  /** RPC 173 ApplyActorAnimation (null after RPC 174 ClearActorAnimations); played through the rig once the ped is up. */
  readonly animation: AnimationData | null;
  readonly health: number;
  readonly invulnerable: boolean;
  readonly position: Readonly<WireVector3>;
  /** The ped's animation rig (null while the model loads, or when it has no skeleton). */
  readonly rig: null | RemotePedRig;
  readonly skin: number;
  readonly wrapper: Object3D;
}

/** Everything the actor world needs from the host app. */
export interface ActorSystemDeps {
  /** Root for server entities (native GTA Z-up; `game.getEntityRoot()`). */
  entityRoot: Object3D;
  /** Loads a fresh ped wrapper + rig for a skin (the same loader the remote players use). */
  loadPed: (skin: null | number) => Promise<LoadedPed>;
}

interface ActorEntry {
  angle: number;
  animation: AnimationData | null;
  health: number;
  invulnerable: boolean;
  position: WireVector3;
  release: (() => void) | null;
  rig: null | RemotePedRig;
  skin: number;
  readonly wrapper: Group;
}

/** Actors stand still: the rig idles unless a scripted animation (RPC 173) runs. */
const ACTOR_POSE: RigPose = {
  aiming: false,
  dead: false,
  enteringVehicle: false,
  seated: null,
  specialAction: 0,
  speed: 0,
};

/**
 * Script actors (RPC 171-178): static NPC peds the script places — one ped
 * wrapper per actor id at the wire `Position`/`Angle` (degrees, like every
 * SA heading on the wire), moved/turned by RPC 176/175, health tracked (RPC
 * 178). The ped model (+ its animation rig, O2) loads asynchronously through
 * the host loader; a hide (or a re-show) that lands meanwhile wins. Fits the
 * game loop's `System` interface: `update` ticks the rigs (idle, or the RPC
 * 173/174 scripted clip) on the system's own clock.
 */
export class ActorSystem implements System {
  readonly name = 'server-actors';

  private readonly actors = new Map<number, ActorEntry>();
  /** Milliseconds accumulated from `update` deltas — the rigs' clock (scripted clip timers run on it). */
  private clockMs = 0;
  private readonly root = new Group();

  constructor(private readonly deps: ActorSystemDeps) {
    this.root.name = 'ServerActors';
    deps.entityRoot.add(this.root);
  }

  /** The tracked actors by id (tests/hooks; a failed ped load drops the actor). */
  actorsOf(): ReadonlyMap<number, ActorRecord> {
    return this.actors;
  }

  apply(event: ActorEvent): void {
    switch (event.type) {
      case 'animation':
        this.patch(event.data.ActorID, (actor) => {
          actor.animation = event.data.Anim;
          actor.rig?.applyScripted(event.data.Anim, this.clockMs);
        });
        break;
      case 'clearAnimations':
        this.patch(event.data.ActorID, (actor) => {
          actor.animation = null;
          actor.rig?.clearScripted();
        });
        break;
      case 'facingAngle':
        this.patch(event.data.ActorID, (actor) => {
          const heading = headingQuaternion(event.data.Angle);
          actor.angle = event.data.Angle;
          actor.wrapper.quaternion.set(heading.x, heading.y, heading.z, heading.w);
        });
        break;
      case 'health':
        this.patch(event.data.ActorID, (actor) => {
          actor.health = event.data.Health;
        });
        break;
      case 'hide':
        this.hide(event.data.ActorID);
        break;
      case 'position':
        this.patch(event.data.ActorID, (actor) => {
          const { x, y, z } = event.data.Pos;
          actor.position = { x, y, z };
          actor.wrapper.position.set(x, y, z);
        });
        break;
      case 'show':
        this.show(event.data);
        break;
    }
  }

  /** Remove every actor but keep the system mounted (disconnect reset — the root stays). */
  clear(): void {
    for (const actorId of [...this.actors.keys()]) {
      this.hide(actorId);
    }
  }

  /** Remove every actor (disconnect teardown). */
  dispose(): void {
    this.clear();
    this.root.removeFromParent();
  }

  /** Advance the actors' clock and animate every rigged ped (`delta` in seconds, like every System). */
  update(delta: number): void {
    this.clockMs += delta * 1000;
    for (const actor of this.actors.values()) {
      actor.rig?.apply(ACTOR_POSE, this.clockMs, delta);
    }
  }

  /** RPC 172 HideActorForPlayer (unknown ids are a no-op). */
  private hide(actorId: number): void {
    const actor = this.actors.get(actorId);
    if (actor === undefined) {
      return;
    }
    this.actors.delete(actorId);
    actor.wrapper.removeFromParent();
    actor.rig?.dispose();
    actor.rig = null;
    const release = actor.release;
    actor.release = null;
    release?.();
  }

  /** Apply a change to a tracked actor (events for an unknown/hidden id are dropped). */
  private patch(actorId: number, change: (actor: ActorEntry) => void): void {
    const actor = this.actors.get(actorId);
    if (actor !== undefined) {
      change(actor);
    }
  }

  /** RPC 171 ShowActorForPlayer (a re-sent id replaces the actor wholesale — skin/pose change). */
  private show(data: ShowActorForPlayer): void {
    this.hide(data.ActorID);
    const wrapper = new Group();
    wrapper.name = `Actor:${data.ActorID}`;
    wrapper.position.set(data.Position.x, data.Position.y, data.Position.z);
    const heading = headingQuaternion(data.Angle);
    wrapper.quaternion.set(heading.x, heading.y, heading.z, heading.w);
    const actor: ActorEntry = {
      angle: data.Angle,
      animation: null,
      health: data.Health,
      invulnerable: data.Invulnerable,
      position: { x: data.Position.x, y: data.Position.y, z: data.Position.z },
      release: null,
      rig: null,
      skin: data.SkinID,
      wrapper,
    };
    this.root.add(wrapper);
    this.actors.set(data.ActorID, actor);
    this.deps
      .loadPed(data.SkinID)
      .then((ped) => {
        // The actor may have been hidden (or re-shown) while the model loaded.
        if (this.actors.get(data.ActorID) !== actor) {
          ped.rig?.dispose();
          ped.release?.();

          return;
        }
        wrapper.add(ped.object);
        actor.rig = ped.rig;
        actor.release = ped.release ?? null;
        if (actor.animation !== null) {
          ped.rig?.applyScripted(actor.animation, this.clockMs); // RPC 173 landed before the ped did
        }
      })
      .catch(() => {
        if (this.actors.get(data.ActorID) === actor) {
          this.hide(data.ActorID); // no ped to show: drop it (the session's actorsOf() keeps the record)
        }
      });
  }
}
