/**
 * The Body Atlas: public API. Import from "@/ui/atlas".
 */
export { Atlas, MIN_3D_WIDTH } from "./Atlas";
export { AtlasMap, type AtlasMapProps } from "./AtlasMap";
export { RegionList, type RegionListProps } from "./RegionList";
export { isRegionId, mirrorRegion, regionById, regionGroups, regionIndex, regions, wholeBody, type RegionGroup, type RegionId, type RegionInfo } from "./regions";
export {
  clampLayer,
  coverageNote,
  COVERAGE_FLOOR,
  directionGlyph,
  hoverText,
  LAYER_MAX,
  LAYER_NAMES,
  layerName,
  regionState,
  valueText,
  washOf,
  type AtlasHandle,
  type AtlasMode,
  type AtlasPin,
  type AtlasProps,
  type RegionState,
  type RegionValue,
  type Wash,
} from "./values";
export { BODY_HEIGHT, getBody, raycastBody, regionAt, type BodyModel, type RegionAnchor } from "./body";
export { surfacePointOf } from "./pins";
