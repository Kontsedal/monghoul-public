import { describe, expect, it } from 'bun:test';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { MONGO_SCHEMA_MAX_DOCUMENTS } from '@shared/providers/mongodb/mongodbLimits';
import type { MCPToolContext } from '@sidecar/mcp/mcpToolContext';
import { registerSchemaTools } from '@sidecar/mcp/tools/schemaTools';
import { type ZodRawShape, z } from 'zod';

/**
 * `mongodb_schema_analyze` bounds its sample size, and its description states the bound so an
 * assistant can pick a size the tool takes. The SDK parses the arguments against the shape the
 * tool registers, so the test parses against that same shape.
 */

type Registered = { description: string; shape: ZodRawShape };

function registeredTools(): Map<string, Registered> {
  const tools = new Map<string, Registered>();
  const server = {
    tool: (name: string, description: string, shape: ZodRawShape) => {
      tools.set(name, { description, shape });
    }
  } as unknown as McpServer;
  registerSchemaTools(server, { operationsModel: {} } as unknown as MCPToolContext);
  return tools;
}

describe('mongodb_schema_analyze', () => {
  const tool = registeredTools().get('mongodb_schema_analyze');
  if (!tool) throw new Error('mongodb_schema_analyze is not registered');
  const input = z.object(tool.shape);
  const target = { connectionId: 'p1', dbName: 'db', collectionName: 'c' };

  it('takes the maximum and refuses one document more', () => {
    expect(input.safeParse({ ...target, sampleSize: MONGO_SCHEMA_MAX_DOCUMENTS }).success).toBe(
      true
    );
    expect(input.safeParse({ ...target, sampleSize: MONGO_SCHEMA_MAX_DOCUMENTS + 1 }).success).toBe(
      false
    );
  });

  it('refuses a sample size that is not a whole number', () => {
    expect(input.safeParse({ ...target, sampleSize: 100.5 }).success).toBe(false);
  });

  it('states the maximum in the sample size description', () => {
    const sampleSize = tool.shape['sampleSize'] as z.ZodType;
    expect(sampleSize.description).toContain(String(MONGO_SCHEMA_MAX_DOCUMENTS));
  });
});
