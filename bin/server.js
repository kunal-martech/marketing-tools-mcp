#!/usr/bin/env node
// stdio entry point. stdout belongs to the MCP protocol; diagnostics go to stderr only.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer } from '../src/server.js';

const server = createServer();
const transport = new StdioServerTransport();

let closing = false;
async function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  try {
    await server.close();
  } catch (e) {
    process.stderr.write(`[marketing-tools-mcp] error while closing: ${e && e.message ? e.message : e}\n`);
  }
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
process.stdin.on('end', () => shutdown(0));
process.stdin.on('close', () => shutdown(0));
process.on('uncaughtException', (e) => {
  process.stderr.write(`[marketing-tools-mcp] uncaught: ${e && e.stack ? e.stack : e}\n`);
  shutdown(1);
});

try {
  await server.connect(transport);
  process.stderr.write('[marketing-tools-mcp] ready on stdio\n');
} catch (e) {
  process.stderr.write(`[marketing-tools-mcp] failed to start: ${e && e.message ? e.message : e}\n`);
  process.exit(1);
}
