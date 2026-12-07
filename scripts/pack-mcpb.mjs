// Packs dist-mcpb/softglaze-browser.mcpb (the Claude Desktop extension) from the stdio bridge.
// Usage: node scripts/pack-mcpb.mjs [outDir] [port]
// The bundle holds no token: Claude Desktop asks for it when the extension is installed.
// The same code runs behind the AI page's "Download for Claude Desktop" button.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { BUNDLE_NAME, packMcpb } = require('../src/main/ai/mcpbPack.js');
const { version } = require('../package.json');

const outDir = path.resolve(process.argv[2] || path.join(root, 'dist-mcpb'));
const port = Number(process.argv[3]) || 8080;
const buf = await packMcpb({ bridgePath: path.join(root, 'src', 'main', 'ai', 'bridge', 'softglaze-mcp-bridge.js'), version, port });
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, BUNDLE_NAME);
fs.writeFileSync(out, buf);
console.log(`${out} (${buf.length} bytes)`);
