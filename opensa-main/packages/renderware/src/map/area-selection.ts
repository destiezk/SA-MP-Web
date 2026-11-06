import { interiorId } from '../parsers/text/interior';

/** CEntity::IsInArea: area 13 is visible/collidable in every area; IPL high bits are flags. */
export function matchesWorldArea(encodedArea: number, currentArea: number): boolean {
  const area = interiorId(encodedArea);

  return area === 13 || area === interiorId(currentArea);
}
