// ── Public API for the AST-based MongoDB editor parse module ──────────────

// Main analysis functions
export { analyzeQuery } from './analyzeQuery';
export { analyzeStageBody } from './analyzeStageBody';

// Collection detection
export { extractReferencedCollections } from './extractReferencedCollections';

// Stage field analysis
export { computeFieldPathsPerStage } from './stageFields';
