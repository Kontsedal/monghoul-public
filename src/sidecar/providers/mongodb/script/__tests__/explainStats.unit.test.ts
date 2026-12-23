import { describe, expect, it } from 'bun:test';
import { extractExplainStats } from '@sidecar/providers/mongodb/script/explainStats';

describe('extractExplainStats', () => {
  it('returns undefined for null input', () => {
    expect(extractExplainStats(null)).toBeUndefined();
  });

  it('returns undefined for undefined input', () => {
    expect(extractExplainStats(undefined)).toBeUndefined();
  });

  it('returns undefined for empty object', () => {
    expect(extractExplainStats({})).toBeUndefined();
  });

  it('returns undefined when no executionStats or stages', () => {
    expect(extractExplainStats({ queryPlanner: {} })).toBeUndefined();
  });

  describe('find explain format', () => {
    it('extracts stats from basic COLLSCAN explain', () => {
      const explain = {
        queryPlanner: {
          winningPlan: {
            stage: 'COLLSCAN'
          }
        },
        executionStats: {
          totalDocsExamined: 1000,
          totalKeysExamined: 0,
          nReturned: 50,
          executionTimeMillis: 12
        }
      };

      const result = extractExplainStats(explain);
      expect(result).toEqual({
        docsExamined: 1000,
        keysExamined: 0,
        nReturned: 50,
        executionTimeMs: 12,
        planSummary: 'COLLSCAN',
        indexName: undefined
      });
    });

    it('extracts index name from IXSCAN plan', () => {
      const explain = {
        queryPlanner: {
          winningPlan: {
            stage: 'FETCH',
            inputStage: {
              stage: 'IXSCAN',
              indexName: 'email_1'
            }
          }
        },
        executionStats: {
          totalDocsExamined: 1,
          totalKeysExamined: 1,
          nReturned: 1,
          executionTimeMillis: 0
        }
      };

      const result = extractExplainStats(explain);
      expect(result).toBeDefined();
      expect(result!.planSummary).toBe('IXSCAN');
      expect(result!.indexName).toBe('email_1');
      expect(result!.keysExamined).toBe(1);
    });

    it('traverses nested inputStage to find deepest stage', () => {
      const explain = {
        queryPlanner: {
          winningPlan: {
            stage: 'SORT',
            inputStage: {
              stage: 'FETCH',
              inputStage: {
                stage: 'IXSCAN',
                indexName: 'compound_idx'
              }
            }
          }
        },
        executionStats: {
          totalDocsExamined: 100,
          totalKeysExamined: 100,
          nReturned: 100,
          executionTimeMillis: 5
        }
      };

      const result = extractExplainStats(explain);
      expect(result!.planSummary).toBe('IXSCAN');
      expect(result!.indexName).toBe('compound_idx');
    });

    it('handles MongoDB 6+ queryPlan wrapper', () => {
      const explain = {
        queryPlanner: {
          winningPlan: {
            queryPlan: {
              stage: 'FETCH',
              inputStage: {
                stage: 'IXSCAN',
                indexName: 'status_1'
              }
            }
          }
        },
        executionStats: {
          totalDocsExamined: 50,
          totalKeysExamined: 50,
          nReturned: 50,
          executionTimeMillis: 2
        }
      };

      const result = extractExplainStats(explain);
      expect(result!.planSummary).toBe('IXSCAN');
      expect(result!.indexName).toBe('status_1');
    });

    it('defaults to COLLSCAN when no winningPlan', () => {
      const explain = {
        queryPlanner: {},
        executionStats: {
          totalDocsExamined: 500,
          totalKeysExamined: 0,
          nReturned: 10,
          executionTimeMillis: 30
        }
      };

      const result = extractExplainStats(explain);
      expect(result!.planSummary).toBe('COLLSCAN');
    });

    it('defaults stats to 0 when fields are missing', () => {
      const explain = {
        executionStats: {}
      };

      const result = extractExplainStats(explain);
      expect(result).toEqual({
        docsExamined: 0,
        keysExamined: 0,
        nReturned: 0,
        executionTimeMs: 0,
        planSummary: 'COLLSCAN',
        indexName: undefined
      });
    });

    it('uses UNKNOWN when stage name is missing', () => {
      const explain = {
        queryPlanner: {
          winningPlan: {}
        },
        executionStats: {
          totalDocsExamined: 10,
          totalKeysExamined: 0,
          nReturned: 10,
          executionTimeMillis: 1
        }
      };

      const result = extractExplainStats(explain);
      expect(result!.planSummary).toBe('UNKNOWN');
    });

    it('does not set indexName for non-IXSCAN stages', () => {
      const explain = {
        queryPlanner: {
          winningPlan: {
            stage: 'COLLSCAN'
          }
        },
        executionStats: {
          totalDocsExamined: 200,
          totalKeysExamined: 0,
          nReturned: 200,
          executionTimeMillis: 8
        }
      };

      const result = extractExplainStats(explain);
      expect(result!.indexName).toBeUndefined();
    });
  });

  describe('aggregate explain format', () => {
    it('extracts stats from aggregate explain with $cursor stage', () => {
      const explain = {
        stages: [
          {
            $cursor: {
              queryPlanner: {
                winningPlan: {
                  stage: 'COLLSCAN'
                }
              },
              executionStats: {
                totalDocsExamined: 5000,
                totalKeysExamined: 0,
                nReturned: 5000,
                executionTimeMillis: 45
              }
            }
          },
          { $group: {} }
        ]
      };

      const result = extractExplainStats(explain);
      expect(result).toBeDefined();
      expect(result!.docsExamined).toBe(5000);
      expect(result!.executionTimeMs).toBe(45);
      expect(result!.planSummary).toBe('COLLSCAN');
    });

    it('returns undefined for stages array without $cursor', () => {
      const explain = {
        stages: [{ $match: {} }, { $group: {} }]
      };

      expect(extractExplainStats(explain)).toBeUndefined();
    });

    it('returns undefined for empty stages array', () => {
      const explain = { stages: [] };
      expect(extractExplainStats(explain)).toBeUndefined();
    });

    it('returns undefined when stages is not an array', () => {
      const explain = { stages: 'not-array' };
      expect(extractExplainStats(explain)).toBeUndefined();
    });
  });
});
