import type { VehicleKind } from '../interfaces/world-adapter.interface';

/** Rendering accepts every catalog type; only implemented simulation types become enterable. */
export function vehicleKind(type: string): VehicleKind {
  switch (type.toLowerCase()) {
    case 'bike':
      return 'bike';
    case 'bmx':
      return 'bicycle';
    case 'boat':
      return 'boat';
    case 'car':
      return 'car';
    case 'heli':
      return 'heli';
    case 'plane':
      return 'plane';
    case 'quad':
      return 'quad';
    case 'train':
      return 'train';
    default:
      return 'unsupported';
  }
}
