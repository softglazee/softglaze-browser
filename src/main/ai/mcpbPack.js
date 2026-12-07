'use strict';
// Packs the SoftGlaze extension for Claude Desktop (.mcpb: a zip with manifest.json and the stdio
// bridge) from the bridge script in this repo. The bundle never contains a token: Claude Desktop
// asks for the token and the address when the extension is installed (manifest user_config, with
// the token marked sensitive).
//
// Manifest schema (manifest_version 0.3, checked 7 Dec 2026):
//   https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md
// Used by the AI page ("Download for Claude Desktop", through ipc.js) and by scripts/pack-mcpb.mjs.
const fs = require('node:fs');
const archiver = require('archiver');

const BUNDLE_NAME = 'softglaze-browser.mcpb';
const BRIDGE_ENTRY = 'server/softglaze-mcp-bridge.js';

function buildManifest({ version = '1.0.0', port = 8080 } = {}) {
  const v = /^\d+\.\d+\.\d+/.test(String(version)) ? String(version) : '1.0.0';
  const p = Number.isInteger(Number(port)) && Number(port) > 0 ? Number(port) : 8080;
  return {
    manifest_version: '0.3',
    name: 'softglaze',
    display_name: 'SoftGlaze Browser',
    version: v,
    description: 'Work with your SoftGlaze Browser profiles, proxies, macros and pages from Claude. Every change asks you for approval inside SoftGlaze.',
    long_description: 'Connects Claude Desktop to the SoftGlaze Browser app on this computer (127.0.0.1 only). Claude can list and check profiles and proxies, start and stop profiles, run macros and act inside a running profile\'s pages through its own proxy and fingerprint. Anything that changes something asks you in the SoftGlaze app first, and every call is audited. You need SoftGlaze Browser running with SoftGlaze AI switched on, and a token from the SoftGlaze AI page.',
    author: { name: 'SOFTGLAZE (SMC-PRIVATE) LIMITED', url: 'https://softglaze.com' },
    homepage: 'https://browser.softglaze.com/features/ai-agents',
    documentation: 'https://browser.softglaze.com/docs',
    support: 'https://browser.softglaze.com/contact',
    license: 'BUSL-1.1',
    keywords: ['softglaze', 'browser profiles', 'proxies', 'automation', 'mcp'],
    server: {
      type: 'node',
      entry_point: BRIDGE_ENTRY,
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/' + BRIDGE_ENTRY],
        env: {
          SOFTGLAZE_TOKEN: '${user_config.token}',
          SOFTGLAZE_MCP_URL: '${user_config.url}'
        }
      }
    },
    user_config: {
      token: {
        type: 'string',
        title: 'SoftGlaze AI token',
        description: 'Create one in SoftGlaze Browser: SoftGlaze AI page, Tokens, Create token. It starts with sgai_.',
        sensitive: true,
        required: true
      },
      url: {
        type: 'string',
        title: 'SoftGlaze AI address',
        description: 'Shown on the SoftGlaze AI page. Change it only if you changed the port.',
        default: `http://127.0.0.1:${p}/mcp`,
        required: false
      }
    },
    tools_generated: true,
    prompts_generated: true,
    compatibility: { platforms: ['win32', 'darwin', 'linux'], runtimes: { node: '>=18.0.0' } }
  };
}

// -> Promise<Buffer>
function packMcpb({ bridgePath, version, port } = {}) {
  return new Promise((resolve, reject) => {
    let script;
    try { script = fs.readFileSync(bridgePath); } catch (e) { reject(new Error(`The stdio bridge was not found at ${bridgePath}.`)); return; }
    const zip = archiver('zip', { zlib: { level: 9 } });
    const chunks = [];
    zip.on('data', (c) => chunks.push(c));
    zip.on('error', reject);
    zip.on('end', () => resolve(Buffer.concat(chunks)));
    const date = new Date('2026-01-01T00:00:00Z'); // fixed, so the same inputs give the same file
    zip.append(JSON.stringify(buildManifest({ version, port }), null, 2) + '\n', { name: 'manifest.json', date });
    zip.append(script, { name: BRIDGE_ENTRY, date });
    zip.finalize();
  });
}

module.exports = { BUNDLE_NAME, BRIDGE_ENTRY, buildManifest, packMcpb };
