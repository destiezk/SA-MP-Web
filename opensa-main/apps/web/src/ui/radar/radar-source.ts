import type { MpConnection } from '@opensa/game/plugins/mp/mp-connection';
import type { BoardEntry, LocalPlayerState } from '@samp-web/client/samp-session.js';

import { headingFromQuat } from '@opensa/game/vehicle/enter-vehicle.system';

import type { RadarVehicle } from './radar-range';
import type { RadarInput, RadarPosition, RadarSource } from './radar-state';

type RadarConnection = Pick<
  MpConnection,
  | 'checkpointOf'
  | 'gangZonesOf'
  | 'interior'
  | 'isSelectingClass'
  | 'localPlayerId'
  | 'mapIconsOf'
  | 'playerMarkerMode'
  | 'playerMarkersOf'
  | 'raceCheckpointOf'
  | 'status'
>;
interface RadarEntity {
  wrapper: { position: RadarPosition };
}

/**
 * PlayerInit.ShowPlayerMarkers values. Verified: the numbering is the Pawn
 * PLAYER_MARKERS_MODE_OFF=0/GLOBAL=1/STREAMED=2 enum (omp-server/qawno/include/omp_core.inc:223-237);
 * the open.mp sources carry the raw int (core.hpp:146, core_impl.hpp:72 `PlayerMarkerMode_Global`
 * default) and packet 208 is only sent while the mode is Global (player_pool.hpp:2137).
 */
export const PLAYER_MARKER_MODE = { global: 1, off: 0, streamed: 2 } as const;

/** MpWorld's entity root and the local state BOTH use native GTA Z-up coordinates. */
export function createRadarSource({
  connection,
  localHeading,
  localState,
  localVehicle,
  playerEntityOf,
  players,
}: {
  connection: RadarConnection;
  /** The local player's heading right now, allocation-free (the 60 Hz view reads it; absent = the polled heading). */
  localHeading?: () => number;
  localState: () => LocalPlayerState;
  /** The vehicle the local player drives (null/absent = on foot), for the native speed zoom. */
  localVehicle?: () => null | RadarVehicle;
  playerEntityOf: (id: number) => null | RadarEntity;
  players: () => Iterable<BoardEntry>;
}): RadarSource {
  return {
    heading: localHeading,
    read: (): RadarInput => {
      const local = localState();
      const q = local.rotation ?? { w: 1, x: 0, y: 0, z: 0 };
      const mode = connection.playerMarkerMode();
      const board = mode === PLAYER_MARKER_MODE.off ? [] : [...players()];
      const localId = connection.localPlayerId();
      const markerPool = mode === PLAYER_MARKER_MODE.global ? connection.playerMarkersOf() : null;

      return {
        checkpoint: connection.checkpointOf(),
        connection: connection.status().connection,
        gangZones: connection.gangZonesOf(),
        headingRadians: headingFromQuat([q.x, q.y, q.z, q.w]),
        interior: connection.interior(),
        mapIcons: connection.mapIconsOf(),
        // Packet 208 markers only for players with no streamed entity: a streamed entity's live
        // pose beats the marker packet's coarser, slower position, so no player is drawn twice.
        markers:
          markerPool === null
            ? []
            : board.flatMap((info) => {
                if (info.id === localId || playerEntityOf(info.id) !== null) return [];
                const marker = markerPool.get(info.id);

                return marker === undefined ? [] : [{ ...info, position: { x: marker.x, y: marker.y, z: marker.z } }];
              }),
        origin: local.position,
        players: board.flatMap((info) => {
          const entity = playerEntityOf(info.id);
          if (entity === null) return [];
          const { x, y, z } = entity.wrapper.position;

          return [{ ...info, position: { x, y, z } }];
        }),
        raceCheckpoint: connection.raceCheckpointOf(),
        selecting: connection.isSelectingClass(),
        // Mode 1: a streamed player beyond the radar range keeps its blip on the rim (the marker
        // above is suppressed for it); mode 2 keeps the 180 m streamed-only cull.
        streamedPlayersGlobal: mode === PLAYER_MARKER_MODE.global,
        vehicle: localVehicle?.() ?? null,
      };
    },
  };
}
