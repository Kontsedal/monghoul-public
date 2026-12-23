/**
 * The MongoDB limits that the sidecar's routes and the renderer must agree on.
 */

/**
 * The documents one schema analysis samples at most. The Schema window's largest preset, the
 * stored sample-size setting, the `analyzeSchema` route and the MCP schema tool all stop here,
 * because the analysis keeps every sampled document in the sidecar's memory.
 */
export const MONGO_SCHEMA_MAX_DOCUMENTS = 10_000;
