/** [JUDGEMENT] Offline recovery until native hospital and death timing are implemented.
 * Multiplayer lives remain under the server/session's spawn lifecycle.
 */
export class OfflineRespawn {
  private since: null | number = null;
  private committed = false;

  constructor(private readonly delayMs = 3000) {}

  update(now: number, offline: boolean, dead: boolean): 'begin' | 'cancel' | 'none' | 'respawn' {
    if (!offline || !dead) {
      const wasWaiting = this.since !== null && !this.committed;
      this.since = null;
      this.committed = false;
      return wasWaiting ? 'cancel' : 'none';
    }
    if (this.since === null) {
      this.since = now;
      return 'begin';
    }
    if (!this.committed && now - this.since >= this.delayMs) {
      this.committed = true;
      return 'respawn';
    }
    return 'none';
  }
}
