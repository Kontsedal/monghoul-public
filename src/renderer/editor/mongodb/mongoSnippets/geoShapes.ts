/**
 * The shape specifiers that go INSIDE a geospatial operator — the argument of `$geoWithin`,
 * `$near` and `$nearSphere` rather than an operator in their own right.
 */
import type { MongoSnippet } from './types';

export const GEO_SHAPES: MongoSnippet[] = [
  {
    label: '$geometry',
    operator: '$geometry',
    kind: 'operator',
    detail: 'A GeoJSON object for a geospatial operator',
    documentation: 'The GeoJSON form, which works with both 2d and 2dsphere indexes.',
    sortText: 'd501_geometry',
    insertText: `{"\\$geometry": {
    type: "\${1:Point}",
    coordinates: \${2:[0, 0]}
  }
}`
  },
  {
    label: '$box',
    operator: '$box',
    kind: 'operator',
    detail: 'A rectangle, for $geoWithin',
    documentation: 'Legacy coordinate pairs: the bottom-left and top-right corners.',
    sortText: 'd502_box',
    insertText: `{"\\$box": [[\${1:0}, \${2:0}], [\${3:10}, \${4:10}]]}`
  },
  {
    label: '$polygon',
    operator: '$polygon',
    kind: 'operator',
    detail: 'A polygon, for $geoWithin',
    documentation: 'Legacy coordinate pairs. The ring closes automatically.',
    sortText: 'd503_polygon',
    insertText: `{"\\$polygon": [[\${1:0}, \${2:0}], [\${3:0}, \${4:10}], [\${5:10}, \${6:10}]]}`
  },
  {
    label: '$center',
    operator: '$center',
    kind: 'operator',
    detail: 'A circle on a flat plane, for $geoWithin',
    documentation: 'Legacy coordinates: a centre point and a radius in the same units.',
    sortText: 'd504_center',
    insertText: `{"\\$center": [[\${1:0}, \${2:0}], \${3:10}]}`
  },
  {
    label: '$centerSphere',
    operator: '$centerSphere',
    kind: 'operator',
    detail: 'A circle on a sphere, for $geoWithin',
    documentation: 'Centre point plus a radius in RADIANS — divide kilometres by 6378.1.',
    sortText: 'd505_centerSphere',
    insertText: `{"\\$centerSphere": [[\${1:0}, \${2:0}], \${3:0.001}]}`
  },
  {
    label: '$maxDistance',
    operator: '$maxDistance',
    kind: 'operator',
    detail: 'The maximum distance for $near or $nearSphere',
    documentation: 'Metres for GeoJSON, radians for legacy coordinate pairs.',
    sortText: 'd506_maxDistance',
    insertText: `{"\\$maxDistance": \${1:1000}}`
  },
  {
    label: '$minDistance',
    operator: '$minDistance',
    kind: 'operator',
    detail: 'The minimum distance for $near or $nearSphere',
    documentation: 'Metres for GeoJSON, radians for legacy coordinate pairs.',
    sortText: 'd507_minDistance',
    insertText: `{"\\$minDistance": \${1:0}}`
  }
];
