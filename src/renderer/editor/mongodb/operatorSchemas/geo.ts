/** The option keys of the GeoJSON shape specifier. */
import type { OperatorField } from './types';

export const GEO_SCHEMAS: Record<string, OperatorField[]> = {
  $geometry: [
    {
      name: 'type',
      detail: 'string',
      documentation: 'Point, LineString, Polygon, MultiPolygon and the rest',
      required: true
    },
    {
      name: 'coordinates',
      detail: 'array',
      documentation: 'Coordinates in the shape the type requires',
      required: true
    },
    { name: 'crs', detail: 'document', documentation: 'An alternative coordinate reference system' }
  ]
};
