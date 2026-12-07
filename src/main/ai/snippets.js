'use strict';
// Connect snippets for the AI page and the website guide, generated with the real port and a
// <YOUR_TOKEN> placeholder. Formats checked against each client's official docs on 7 Nov 2026 and
// re-checked on 7 Dec 2026 (the lines below carry the 7 Dec result):
//   Claude Code   code.claude.com/docs/en/mcp           claude mcp add --transport http ... --header
//   Claude Desktop (stdio only in claude_desktop_config.json; remote HTTP needs a bridge)
//                 modelcontextprotocol.io/docs/develop/connect-local-servers: %APPDATA%Claudeclaude_desktop_config.json
//                 .mcpb: manifest_version 0.3, github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md (see mcpbPack.js)
//   Cursor        cursor.com/docs/mcp (now redirects to docs.grok.com/build/agents-window/mcp)
//                                                        ~/.cursor/mcp.json  mcpServers.url + headers, ${env:NAME} allowed
//   VS Code       code.visualstudio.com/docs/copilot/reference/mcp-configuration
//                                                        .vscode/mcp.json servers.type "http" + inputs
//   Gemini CLI    geminicli.com/docs/tools/mcp-server     ~/.gemini/settings.json mcpServers.httpUrl
//                 (page banner: Gemini CLI was replaced by Antigravity CLI on 18 Jun 2026; keys unchanged)
//   Antigravity   antigravity.google/docs/mcp (CLI + IDE)  ~/.gemini/config/mcp_config.json, workspace .agents/mcp_config.json
//                 antigravity.google/docs/cli/mcp          remote: serverUrl (alias url; httpUrl/sseUrl NOT supported) + headers,
//                                                          stdio: command/args/env/cwd, optional disabled + timeoutSeconds.
//                 Docs are silent on plain http://127.0.0.1 (all examples https), so the stdio bridge is the
//                 primary form on the card and the remote form is the alternative.
//   Codex / ChatGPT desktop  learn.chatgpt.com/docs/extend/mcp  ~/.codex/config.toml (shared)
//   Windsurf      ~/.codeium/windsurf/mcp_config.json serverUrl + headers. docs.windsurf.com now redirects to
//                 docs.devin.ai/desktop/cascade/mcp: user file %APPDATA%devinmcp_config.json (~/.config/devin/
//                 on macOS/Linux), keys url + transport "http" + headers (docs.devin.ai/cli/extensibility/mcp/configuration)
//   Cline         docs.cline.bot/mcp/configuring-mcp-servers  type "streamableHttp"
//   n8n           docs.n8n.io MCP Client Tool node: "SSE Endpoint" + Bearer credential

const TOKEN = '<YOUR_TOKEN>';

// The SoftGlaze extension for Claude Desktop (asks for the token and the port when installed; also
// what Claude Desktop chats and Cowork use). Live since 9 Nov 2026: 69,312 bytes, SHA-256
// f9d4384c268054cbcda52516e3bc092a0e65cf5a9ac981d1ee8163d9097e974b (.sha256 next to it).
const MCPB_URL = 'https://browser.softglaze.com/downloads/softglaze-browser.mcpb';

function urls(port, host = '127.0.0.1') {
  const base = `http://${host}:${port}`;
  return { mcp: `${base}/mcp`, sse: `${base}/mcp/sse` };
}

const json = (v) => JSON.stringify(v, null, 2);

// bridge: { command, args, env } from bridgeInfo(), so the Claude Desktop config names real paths.
function buildSnippets({ port, bridge }) {
  const u = urls(port);
  const auth = { Authorization: `Bearer ${TOKEN}` };
  const out = [];

  out.push({
    client: 'claude-code',
    title: 'Claude Code',
    kind: 'command',
    where: 'Without the plugins: run in a terminal. Add --scope user to use SoftGlaze in every project. Use the plugins or this command, not both.',
    text: `claude mcp add --transport http softglaze ${u.mcp} --header "Authorization: Bearer ${TOKEN}"`,
    docsUrl: 'https://code.claude.com/docs/en/mcp'
  });

  const desktopEnv = { ...(bridge && bridge.env ? bridge.env : {}), SOFTGLAZE_MCP_URL: u.mcp, SOFTGLAZE_TOKEN: TOKEN };
  out.push({
    client: 'claude-desktop',
    title: 'Claude Desktop',
    kind: 'json',
    where: `Settings > Developer > Edit Config (claude_desktop_config.json), then restart Claude Desktop. Claude Desktop runs local servers over stdio, so this starts the SoftGlaze bridge. Easier: install softglaze-browser.mcpb (${MCPB_URL}), which asks for your token and port and also serves Cowork.`,
    // The window shows `where` in its own language (ai.json connect.clients.<client>.where) and fills
    // these values in; `where` itself stays English for the website guide.
    whereVars: { mcpb: MCPB_URL },
    text: json({
      mcpServers: {
        softglaze: {
          command: bridge && bridge.command ? bridge.command : 'node',
          args: bridge && Array.isArray(bridge.args) ? bridge.args : ['softglaze-mcp-bridge.js'],
          env: desktopEnv
        }
      }
    }),
    docsUrl: 'https://claude.com/docs/connectors/building/mcpb'
  });

  out.push({
    client: 'cursor',
    title: 'Cursor',
    kind: 'json',
    where: '~/.cursor/mcp.json (all projects) or .cursor/mcp.json in a project. To keep the token out of the file use "Bearer ${env:SOFTGLAZE_TOKEN}".',
    text: json({ mcpServers: { softglaze: { url: u.mcp, headers: auth } } }),
    docsUrl: 'https://cursor.com/docs/mcp'
  });

  out.push({
    client: 'vscode',
    title: 'VS Code (GitHub Copilot)',
    kind: 'json',
    where: '.vscode/mcp.json in your workspace, or run "MCP: Open User Configuration". VS Code asks for the token once and stores it securely, so it never sits in the file.',
    text: json({
      inputs: [{ type: 'promptString', id: 'softglaze-token', description: 'SoftGlaze AI token', password: true }],
      servers: { softglaze: { type: 'http', url: u.mcp, headers: { Authorization: 'Bearer ${input:softglaze-token}' } } }
    }),
    docsUrl: 'https://code.visualstudio.com/docs/copilot/reference/mcp-configuration'
  });

  out.push({
    client: 'gemini-cli',
    title: 'Gemini CLI',
    kind: 'json',
    where: '~/.gemini/settings.json (merge into the file; Google now ships this CLI as Antigravity CLI, see the Google Antigravity card), or run: gemini mcp add --transport http -s user --header "Authorization: Bearer <YOUR_TOKEN>" softglaze ' + u.mcp,
    whereVars: { mcp: u.mcp },
    text: json({ mcpServers: { softglaze: { httpUrl: u.mcp, headers: auth } } }),
    docsUrl: 'https://geminicli.com/docs/tools/mcp-server/'
  });

  // Antigravity (Google): the stdio bridge is the primary form because the docs show only https remote
  // URLs; the remote form (serverUrl + headers) is offered as the alternative to try.
  const bridgeEntry = {
    command: bridge && bridge.command ? bridge.command : 'node',
    args: bridge && Array.isArray(bridge.args) ? bridge.args : ['softglaze-mcp-bridge.js'],
    env: desktopEnv
  };
  out.push({
    client: 'antigravity',
    title: 'Google Antigravity',
    kind: 'json',
    where: '~/.gemini/config/mcp_config.json (all projects) or .agents/mcp_config.json in a workspace, then reload MCP servers. The Antigravity docs show only https:// addresses for remote servers, so this uses the SoftGlaze bridge, which starts a local command and works either way. Alternative below: the remote form with serverUrl.',
    text: json({ mcpServers: { softglaze: bridgeEntry } }),
    altTitle: 'Remote form (serverUrl)',
    altText: json({ mcpServers: { softglaze: { serverUrl: u.mcp, headers: auth, timeoutSeconds: 180 } } }),
    docsUrl: 'https://antigravity.google/docs/mcp'
  });

  out.push({
    client: 'codex',
    title: 'ChatGPT desktop / Codex',
    kind: 'toml',
    where: '~/.codex/config.toml (shared by the ChatGPT desktop app, Codex CLI and the IDE extension). Set the environment variable SOFTGLAZE_TOKEN to your token first (Windows: setx SOFTGLAZE_TOKEN "<YOUR_TOKEN>"), then restart the app.',
    text: `[mcp_servers.softglaze]\nurl = "${u.mcp}"\nbearer_token_env_var = "SOFTGLAZE_TOKEN"\ntool_timeout_sec = 120\n`,
    docsUrl: 'https://learn.chatgpt.com/docs/extend/mcp?surface=cli'
  });

  out.push({
    client: 'windsurf',
    title: 'Windsurf',
    kind: 'json',
    where: '~/.codeium/windsurf/mcp_config.json, then refresh MCP servers. Windsurf\'s docs have moved to Devin Desktop, which uses %APPDATA%\\devin\\mcp_config.json (Windows) or ~/.config/devin/mcp_config.json with "url" and "transport": "http" instead of "serverUrl".',
    text: json({ mcpServers: { softglaze: { serverUrl: u.mcp, headers: auth } } }),
    docsUrl: 'https://docs.devin.ai/cli/extensibility/mcp/configuration'
  });

  out.push({
    client: 'cline',
    title: 'Cline',
    kind: 'json',
    where: 'Cline: MCP Servers > Configure (cline_mcp_settings.json).',
    text: json({ mcpServers: { softglaze: { type: 'streamableHttp', url: u.mcp, headers: auth, disabled: false, autoApprove: [] } } }),
    docsUrl: 'https://docs.cline.bot/mcp/configuring-mcp-servers'
  });

  out.push({
    client: 'n8n',
    title: 'n8n (MCP Client Tool)',
    kind: 'json',
    where: 'In the MCP Client Tool node: SSE Endpoint as below, Authentication "Bearer", and your token as the credential. If n8n runs in Docker Desktop, use host.docker.internal instead of 127.0.0.1 and add host.docker.internal to Extra allowed hosts in SoftGlaze AI settings. For unattended workflows use an automation token (pre-approved tools, limited to groups).',
    text: json({ sseEndpoint: u.sse, dockerSseEndpoint: urls(port, 'host.docker.internal').sse, authentication: 'Bearer', token: TOKEN }),
    docsUrl: 'https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.toolmcp/'
  });

  out.push({
    client: 'generic',
    title: 'Other apps (generic HTTP MCP)',
    kind: 'json',
    where: 'Any MCP client that supports Streamable HTTP with headers. Clients that only speak the older HTTP+SSE transport use the SSE URL. Clients that only run local commands use the SoftGlaze bridge (see Claude Desktop).',
    text: json({ name: 'softglaze', transport: 'streamable-http', url: u.mcp, sseUrl: u.sse, headers: auth }),
    docsUrl: 'https://modelcontextprotocol.io/specification/2025-11-25/basic/transports'
  });

  return out;
}

module.exports = { buildSnippets, urls, TOKEN, MCPB_URL };
