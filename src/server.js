import { readFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { errorResult } from './inputs.js';
import * as build from './tools/build_campaign_links.js';
import * as audit from './tools/audit_campaign_links.js';
import * as snippets from './tools/check_snippets.js';
import * as explain from './tools/explain_search_report.js';

export const SERVER_NAME = 'marketing-tools-mcp';
export const TOOLS = [build, audit, snippets, explain];

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
export const SERVER_VERSION = pkg.version;

export function createServer() {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION });
  for (const tool of TOOLS) {
    server.registerTool(tool.name, tool.config, async (args) => {
      try {
        return await tool.handler(args);
      } catch (e) {
        // Handlers return isError for bad input; this only catches genuine bugs.
        process.stderr.write(`[${SERVER_NAME}] ${tool.name} failed: ${e && e.stack ? e.stack : e}\n`);
        return errorResult(`${tool.name} failed unexpectedly: ${e && e.message ? e.message : e}`);
      }
    });
  }
  return server;
}
