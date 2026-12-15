import type { RecordFeature, Resource } from './types.js'

/** Every record feature, in the order the interface and the docs list them (ADR 063). */
export const RECORD_FEATURES: readonly RecordFeature[] = [
  'comments',
  'follow',
  'tags',
  'assignments',
  'history',
  'activity',
  'print',
  'savedViews',
  'import',
  'export',
]

/** The features a resource offers: its declared list, or every feature without one. */
export function featuresOf(resource: Pick<Resource, 'features'>): RecordFeature[] {
  return resource.features ? [...resource.features] : [...RECORD_FEATURES]
}

/** True when the resource offers the feature. */
export function hasFeature(resource: Pick<Resource, 'features'>, feature: RecordFeature) {
  return !resource.features || resource.features.includes(feature)
}
