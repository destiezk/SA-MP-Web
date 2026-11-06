/**
 * Class-selection support (M5-7; 2026-10-17 finding 7): the id a panel ENTER
 * must (re-)assert before RPC 129. The CONFIRMED reply's classId wins — it is
 * what the panel DISPLAYS, so the spawned skin always matches what the player
 * saw — with the optimistic cycle ref only bridging a null (the panel mounts
 * after the first reply, so the bridge is belt-and-braces).
 */
export function spawnClassIdOf(confirmed: null | number, optimistic: number): number {
  return confirmed ?? optimistic;
}
