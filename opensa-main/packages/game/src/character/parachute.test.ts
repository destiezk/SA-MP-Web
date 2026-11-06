import { describe, expect, it } from 'vitest';

import {
  canopyDeployedOf,
  PARACHUTE_CLIPS,
  ParachuteDescent,
  parachuteWireIdOf,
  type ParachuteInput,
} from './parachute';

const STEP = 1 / 60;

function input(overrides: Partial<ParachuteInput> = {}): ParachuteInput {
  return {
    armed: true,
    dt: STEP,
    facing: 0,
    fire: false,
    groundDistance: 100,
    grounded: false,
    move: [0, 0],
    velocity: [0, 0, -12],
    ...overrides,
  };
}

/** Steps until the phase changes or the budget runs out; returns the last snapshot. */
function runUntil(planner: ParachuteDescent, input: ParachuteInput, phase: string, budget = 200) {
  let last = planner.step(input).snapshot;
  for (let i = 0; i < budget && last !== null && last.phase !== phase; i += 1) {
    last = planner.step(input).snapshot;
  }

  return last;
}

describe('parachute wire ids (samp.dll table)', () => {
  it('resolves the PARACHUTE library ids the README table pins', () => {
    expect(parachuteWireIdOf('fall_skydive')).toBe(958);
    expect(parachuteWireIdOf('fall_skydive_accel')).toBe(959);
    expect(parachuteWireIdOf('para_decel')).toBe(963);
    expect(parachuteWireIdOf('para_float')).toBe(965);
    expect(parachuteWireIdOf('para_land')).toBe(967);
    expect(parachuteWireIdOf('para_land_water')).toBe(969);
    expect(parachuteWireIdOf('para_open')).toBe(971);
    expect(parachuteWireIdOf('para_steerl')).toBe(976);
    expect(parachuteWireIdOf('para_steerr')).toBe(978);
    expect(parachuteWireIdOf('para_steerr_o')).toBe(979);
    expect(parachuteWireIdOf('fall_skydive_rip_lol')).toBeNull();
  });

  it('shows the canopy exactly on the samp.dll ApplyParachuteAnim ids', () => {
    for (const id of [963, 965, 969, 971, 976, 978]) expect(canopyDeployedOf(id)).toBe(true);
    for (const id of [0, 958, 959, 962, 967, 972, 979, 1134]) expect(canopyDeployedOf(id)).toBe(false);
  });
});

describe('ParachuteDescent entry (PLCHUTE_406)', () => {
  it('stays inactive on the ground', () => {
    const planner = new ParachuteDescent();
    expect(planner.step(input({ grounded: true })).snapshot).toBeNull();
  });

  it('refuses slow falls, shallow clearance, an unarmed ped and unknown ground', () => {
    const slow = new ParachuteDescent();
    expect(slow.step(input({ velocity: [0, 0, -5] })).snapshot).toBeNull();
    const shallow = new ParachuteDescent();
    expect(shallow.step(input({ groundDistance: 19.9 })).snapshot).toBeNull();
    const unarmed = new ParachuteDescent();
    expect(unarmed.step(input({ armed: false })).snapshot).toBeNull();
    const unknown = new ParachuteDescent();
    expect(unknown.step(input({ groundDistance: null })).snapshot).toBeNull();
  });

  it('enters freefall past −10 m/s with > 20 m clearance and seeds the facing', () => {
    const planner = new ParachuteDescent();
    const result = planner.step(input({ facing: 1.25 }));
    expect(result.snapshot?.phase).toBe('freefall');
    expect(result.snapshot?.clip).toBe(PARACHUTE_CLIPS.freefall);
    expect(result.snapshot?.facing).toBeCloseTo(1.25);
    expect(result.snapshot?.deployed).toBe(false);
  });
});

describe('ParachuteDescent freefall', () => {
  it('caps the fall at the native −30 m/s and does not drift with no input', () => {
    const planner = new ParachuteDescent();
    planner.step(input());
    const fast = planner.step(input({ velocity: [0, 0, -45] }));
    expect(fast.displacement[2] / STEP).toBeCloseTo(-30);
    expect(Math.hypot(fast.displacement[0], fast.displacement[1]) / STEP).toBeLessThan(0.5);
  });

  it('maps the joystick to the native clips (deadzone 40/128)', () => {
    const clips = (move: readonly [number, number]): string | null => {
      const planner = new ParachuteDescent();
      planner.step(input({ move }));

      return planner.step(input({ move })).snapshot?.clip ?? null;
    };
    expect(clips([0.9, 0])).toBe(PARACHUTE_CLIPS.steerRight);
    expect(clips([-0.9, 0])).toBe(PARACHUTE_CLIPS.steerLeft);
    expect(clips([0, 0.9])).toBe(PARACHUTE_CLIPS.dive); // forward (native y negative) = dive
    expect(clips([0, 0])).toBe(PARACHUTE_CLIPS.freefall);
    expect(clips([0.2, 0])).toBe(PARACHUTE_CLIPS.freefall); // inside the deadzone
  });

  it('flies forward on a dive and turns right on a right stick', () => {
    const planner = new ParachuteDescent();
    planner.step(input());
    // The planner is stateless in velocity — the caller feeds the previous step back (like the ECS).
    let velocity: readonly [number, number, number] = [0, 0, -30];
    for (let i = 0; i < 180; i += 1) {
      const step = planner.step(input({ move: [0, 1], velocity }));
      velocity = [step.displacement[0] / STEP, step.displacement[1] / STEP, step.displacement[2] / STEP];
    }
    expect(velocity[1]).toBeGreaterThan(10); // the native $1505 dive boost, blended in at 1%/frame
    expect(velocity[0]).toBeCloseTo(0, 5); // facing 0 = north: no sideways drift

    const turn = new ParachuteDescent();
    turn.step(input());
    const before = turn.step(input()).snapshot?.facing ?? 0;
    const after = turn.step(input({ move: [1, 0] })).snapshot?.facing ?? 0;
    expect(after).toBeLessThan(before); // stick right decreases the heading (turn right)
  });
});

describe('ParachuteDescent deploy + canopy', () => {
  it('deploys on the fire key: canopy appears, PARA_OPEN plays, the ramp runs in the second half', () => {
    const planner = new ParachuteDescent();
    planner.step(input());
    const deployed = planner.step(input({ fire: true }));
    expect(deployed.snapshot?.phase).toBe('deploy');
    expect(deployed.snapshot?.deployed).toBe(true);
    expect(deployed.snapshot?.clip).toBe(PARACHUTE_CLIPS.open);
    expect(deployed.snapshot?.sequence).toBe(1);
    expect(deployed.snapshot?.openProgress).toBe(0);
    let snapshot = planner.step(input()).snapshot;
    for (let i = 0; i < 29; i += 1) snapshot = planner.step(input()).snapshot; // ~0.5 s in
    expect(snapshot?.openProgress).toBeCloseTo(0, 1);
    for (let i = 0; i < 31; i += 1) snapshot = planner.step(input()).snapshot; // ~1.0 s in
    expect(snapshot?.openProgress).toBe(1);
    expect(snapshot?.phase).toBe('canopy');
  });

  it('interpolates the fall toward the canopy ride (−30 → −5 m/s)', () => {
    const planner = new ParachuteDescent();
    planner.step(input());
    planner.step(input({ fire: true, velocity: [0, 0, -30] }));
    // Anywhere inside the 1 s deploy window the displacement blend sits strictly between the
    // entry velocity and the ride target — never a snap in either direction.
    const stepVz = planner.step(input({ velocity: [0, 0, -30] })).displacement[2] / STEP;
    expect(stepVz).toBeLessThan(-5);
    expect(stepVz).toBeGreaterThan(-30);
  });

  it('rides at 5 m/s along the facing and slows to the decel target when pulled back', () => {
    const planner = new ParachuteDescent();
    planner.step(input());
    const canopy = runUntil(planner, input({ fire: true }), 'canopy');
    expect(canopy?.phase).toBe('canopy');
    const neutral = planner.step(input()).displacement;
    expect(neutral[0] / STEP).toBeCloseTo(0, 5);
    expect(neutral[1] / STEP).toBeCloseTo(5, 1); // north along facing 0
    // Ride with the velocity fed back (stateless planner, like the ECS loop).
    let vz = -5; // enter the ride at its float target
    let clip: string | null | undefined = null;
    for (let i = 0; i < 240; i += 1) {
      const step = planner.step(input({ move: [0, -1], velocity: [0, 0, vz] })); // pull back
      vz = step.displacement[2] / STEP;
      clip = step.snapshot?.clip ?? null;
    }
    expect(clip).toBe(PARACHUTE_CLIPS.slow);
    expect(vz).toBeGreaterThan(-1.6); // settled at the native $1503 decel target
    expect(vz).toBeLessThan(-1.4);
  });

  it('turns the canopy slower than the freefall (native /15 vs /5)', () => {
    const free = new ParachuteDescent();
    free.step(input());
    const freeTurn = free.step(input({ move: [1, 0] })).snapshot?.facing ?? 0;
    const ride = new ParachuteDescent();
    ride.step(input());
    runUntil(ride, input({ fire: true }), 'canopy');
    const rideTurn = ride.step(input({ move: [1, 0] })).snapshot?.facing ?? 0;
    expect(Math.abs(rideTurn)).toBeGreaterThan(0);
    expect(Math.abs(freeTurn)).toBeGreaterThan(Math.abs(rideTurn));
  });
});

describe('ParachuteDescent landing and exits', () => {
  it('soft landing holds the canopy through the cleanup window and consumes once', () => {
    const planner = new ParachuteDescent();
    planner.step(input());
    runUntil(planner, input({ fire: true }), 'canopy');
    planner.step(input({ velocity: [0, 0, -2] }));
    const landing = planner.step(input({ grounded: true, velocity: [0, 0, -2] }));
    expect(landing.snapshot?.landing).toBe('soft');
    expect(landing.consumed).toBeUndefined();
    let consumed = 0;
    for (let i = 0; i < 80; i += 1) if (planner.step(input({ grounded: true })).consumed) consumed += 1;
    expect(consumed).toBe(1);
    expect(planner.active).toBe(false);
  });

  it('hard landings play the front roll for the 1 s linger', () => {
    const planner = new ParachuteDescent();
    planner.step(input());
    runUntil(planner, input({ fire: true }), 'canopy');
    planner.step(input({ velocity: [0, 0, -6] }));
    const landing = planner.step(input({ grounded: true, velocity: [0, 0, -6] })).snapshot;
    expect(landing?.phase).toBe('land');
    expect(landing?.clip).toBe(PARACHUTE_CLIPS.landRoll);
    expect(landing?.deployed).toBe(true);
    // The linger holds with the ped GROUNDED (a landing is not a new freefall entry).
    let snapshot = planner.step(input({ grounded: true })).snapshot;
    let consumed = 0;
    for (let i = 0; i < 61; i += 1) {
      const step = planner.step(input({ grounded: true }));
      snapshot = step.snapshot;
      if (step.consumed) consumed += 1;
    }
    expect(snapshot).toBeNull();
    expect(consumed).toBe(1);
  });

  it('ground contact during opening uses commanded pre-impact speed, not the resolved zero', () => {
    const planner = new ParachuteDescent();
    planner.step(input({ velocity: [0, 0, -20] }));
    planner.step(input({ fire: true, velocity: [0, 0, -20] }));
    const hit = planner.step(input({ grounded: true, velocity: [0, 0, 0] }));
    expect(hit.snapshot).toBeNull();
    expect(hit.severeImpact).toBe(true);
    expect(hit.consumed).toBe(true);
    expect(planner.step(input({ grounded: true })).consumed).toBeUndefined();
  });

  it('ground contact near the end of opening enters roll and defers cleanup', () => {
    const planner = new ParachuteDescent();
    planner.step(input({ velocity: [0, 0, -12] }));
    planner.step(input({ fire: true, velocity: [0, 0, -12] }));
    for (let i = 0; i < 40; i += 1) planner.step(input());
    const hit = planner.step(input({ grounded: true, velocity: [0, 0, 0] }));
    expect(hit.snapshot?.phase).toBe('land');
    expect(hit.snapshot?.landing).toBe('roll');
    expect(hit.consumed).toBeUndefined();
  });

  it('undeployed ground contact hands back to the fall-damage path', () => {
    const planner = new ParachuteDescent();
    planner.step(input());
    const result = planner.step(input({ grounded: true, velocity: [0, 0, -25] }));
    expect(result.snapshot).toBeNull();
    expect(result.consumed).toBeUndefined();
    expect(planner.active).toBe(false);
  });

  it('dies (exits) as soon as weapon 46 leaves the ped — the dll 0x100A7D00 rule', () => {
    const planner = new ParachuteDescent();
    planner.step(input());
    runUntil(planner, input({ fire: true }), 'canopy');
    const result = planner.step(input({ armed: false }));
    expect(result.snapshot).toBeNull();
    expect(result.consumed).toBeUndefined();
    expect(planner.active).toBe(false);
  });
});
