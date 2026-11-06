import type { TrackedGangZone } from '@samp-web/client/samp-session.js';
import type {
  PlayerHideTextLabel,
  PlayerShowTextLabel,
  SetCheckpoint,
  SetRaceCheckpoint,
} from '@samp-web/netcode/index.js';

/** A normal checkpoint (RPC 107; `size` is the RADIUS). */
export type ServerCheckpoint = SetCheckpoint;

/** One tracked gang zone (RPC 108 + flash state from 121/85). */
export type ServerGangZone = TrackedGangZone;

/** A race checkpoint (RPC 38; `size` is the RADIUS). */
export type ServerRaceCheckpoint = SetRaceCheckpoint;

/** A 3D text label the server showed us (RPC 36, decoded verbatim). */
export type ServerTextLabel = PlayerShowTextLabel;

/** A text-label hide (RPC 58): the raw-key namespaces are already split. */
export type ServerTextLabelHide = PlayerHideTextLabel;

/** SA-MP's INVALID ids (u16 max) — "no attach" in label RPCs. */
export const INVALID_PLAYER_ID = 0xffff;
export const INVALID_VEHICLE_ID = 0xffff;
