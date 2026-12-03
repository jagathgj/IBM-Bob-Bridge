# IBM Bob Bridge

IBM Bob Bridge gives the Bob agent programmatic access to the editor, the integrated terminals, and the rest of the VS Code API.

Bob can call only its built-in tools and tools provided by MCP servers. It cannot call `vscode.*` APIs that belong to another extension. IBM Bob Bridge closes that gap with two components:

```
Bob agent ──MCP (stdio)──▶ dist/bridge.js ──HTTP, 127.0.0.1, bearer token──▶ extension (vscode API)
```

- **Extension** (`dist/extension.js`) runs in the extension host of each Bob window and has full access to the `vscode` API. It listens on a loopback port and requires a random token for every request.
- **MCP server** (`dist/bridge.js`) is a small stdio process that Bob starts. It contains no editor logic. It forwards each tool call to the extension in the matching window, which it selects by workspace folder.

## Requirements

- IBM Bob IDE, or any editor based on VS Code 1.93 or later
- Node.js, available on the `PATH`, to run the MCP server

The Bob Shell command-line client is not required.

## Install

1. Install the extension. In the Extensions view, click **More actions > Install from VSIX**, and then select the file. Alternatively, use the `bobide` launcher, which is the editor command. The `bob` command is the Bob Shell client and cannot install extensions.

   ```bash
   bobide --install-extension bob-bridge-0.1.0.vsix
   ```

   On macOS, if `bobide` is not on your `PATH`, run it from the application bundle:

   ```bash
   "/Applications/IBM Bob.app/Contents/Resources/app/bin/bobide" --install-extension bob-bridge-0.1.0.vsix
   ```

2. Reload the window. A notification asks whether to register IBM Bob Bridge with Bob.

3. Click **Register**, and then click **Reload Window**.

Registration adds a `bob-bridge` entry to `~/.bob/settings/mcp.json`. It does not change any other server in that file. After you update the extension, the same notification offers to update the registration path.

You can also run **IBM Bob Bridge: Register with Bob** from the Command Palette at any time.

### Configure manually

To configure a project-level `.bob/mcp.json` instead, run **IBM Bob Bridge: Copy MCP Server Config**, and then paste the copied configuration into the file. The default configuration pre-approves read-only tools only. Bob still asks for confirmation before it runs a tool that changes state.

### Build from source

```bash
npm install
npm run package
```

The `package` script runs the type check, builds both bundles, and creates `bob-bridge-<version>.vsix`.

## Commands

| Command | Description |
| --- | --- |
| **IBM Bob Bridge: Register with Bob** | Adds or updates the `bob-bridge` entry in `~/.bob/settings/mcp.json`. |
| **IBM Bob Bridge: Copy MCP Server Config** | Copies the MCP server configuration to the clipboard. |
| **IBM Bob Bridge: Show Connection Info** | Shows the loopback port and the location of the access token. |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `bobBridge.port` | `0` | Loopback port for the extension server. A value of `0` selects a free port. |

## Tools

| Area | Tools |
| --- | --- |
| Terminal | `terminal_list`, `terminal_create`, `terminal_run`, `terminal_send_text`, `terminal_read_output`, `terminal_control` |
| Editors and documents | `editor_active`, `editor_tabs`, `editor_set_selection`, `document_open`, `document_read`, `document_edit`, `document_save`, `document_close` |
| Workspace and files | `workspace_info`, `workspace_find_files`, `fs_read`, `fs_write`, `fs_list`, `fs_stat`, `fs_mkdir`, `fs_delete`, `fs_rename` |
| Language features | `diagnostics_get`, `language_provider` |
| Commands | `command_execute`, `command_list` |
| Settings | `config_get`, `config_update` |
| User interface | `window_message`, `window_input_box`, `window_quick_pick`, `output_channel_write`, `status_bar_message`, `clipboard_read`, `clipboard_write`, `open_external` |
| Environment | `env_info`, `extensions_list` |
| Tasks and debugging | `tasks_list`, `tasks_run`, `tasks_terminate`, `debug_state`, `debug_start`, `debug_stop`, `debug_request`, `debug_breakpoints` |
| Generic API access | `vscode_api`, `vscode_api_describe`, `events_poll` |

All line and character positions are 0-based, as in the VS Code API.

## Security

The extension is designed for local use by a single user. It grants the Bob agent the same access to the editor that you have.

- The server binds to `127.0.0.1` only. Every request requires a random 256-bit bearer token, which the server compares in constant time.
- The server rejects requests that have a non-loopback `Host` header, which prevents DNS rebinding. It also rejects any request that has an `Origin` header, which excludes browsers.
- The token is stored in `~/.bob/bob-bridge/instances/<pid>.json`. The directory has mode `0700` and the file has mode `0600`. The extension removes the file when the window closes.
- `open_external` opens only `http` and `https` URLs.

> **Important:** Anyone who can read the token file can run commands as you. The tools `vscode_api`, `command_execute`, and `terminal_*` are intentionally unrestricted. Do not add them to `alwaysAllow`.

## Limitations

- `terminal_run` captures output only when shell integration is active. Shell integration supports bash, zsh, fish, and PowerShell. Without it, the command is sent to the terminal, but its output is not captured.
- `debug_stop` stops the active session only. The VS Code API cannot stop a session by ID.
- When several windows are open, the MCP server selects the window whose workspace folder contains its working directory. To select a window explicitly, set the `BOB_BRIDGE_WORKSPACE` environment variable. If no window matches, it uses the most recently started window.

## Troubleshooting

| Symptom | Resolution |
| --- | --- |
| The agent reports that no Bob window was found. | Confirm that the extension is installed and enabled, and then reload the window. |
| The agent does not list the bob-bridge tools. | Run **IBM Bob Bridge: Register with Bob**, and then reload the window. Confirm that `node` is on the `PATH`. |
| Registration reports that `mcp.json` is not valid JSON. | Correct the file, or add the entry manually by using **IBM Bob Bridge: Copy MCP Server Config**. |
| Extension errors are not visible. | Open **View > Output**, and then select **IBM Bob Bridge**. |

## Development

```bash
npm run typecheck   # type check
npm run build       # build dist/extension.js and dist/bridge.js
npm run watch       # rebuild on change
npm test            # build, then run the tests
```

## License

MIT. See the `LICENSE` file in the package.
