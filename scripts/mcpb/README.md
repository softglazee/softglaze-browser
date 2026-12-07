# Claude Desktop extension (softglaze-browser.mcpb)

The extension is packed from the stdio bridge in this repo:

    node scripts/pack-mcpb.mjs [outDir] [port]     # writes dist-mcpb/softglaze-browser.mcpb

`src/main/ai/mcpbPack.js` holds the manifest (manifest_version 0.3, schema at
https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md) and the zip code. The bundle
contains only `manifest.json` and `server/softglaze-mcp-bridge.js`; no token is baked in. Claude
Desktop asks for the token (marked sensitive) and the address when the extension is installed.

The AI page's "Download for Claude Desktop" button runs the same code in the main process and
saves the file where the user chooses. The copy on https://browser.softglaze.com/downloads/ is
still linked as an alternative (`MCPB_URL` in `src/main/ai/snippets.js`).

Not verified here: opening the file in Claude Desktop (no Claude Desktop on the build machine);
the `mcpb validate` CLI was not run (not installed).
