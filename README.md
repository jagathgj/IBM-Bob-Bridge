# IBM Bob Bridge

IBM Bob Bridge gives the Bob agent programmatic access to the editor, the integrated terminals, and the rest of the VS Code API.

IBM Bob Bridge exposes the VS Code API to Bob as MCP tools. It has two components:

```
Bob agent ──MCP (stdio)──▶ dist/bridge.js ──HTTP, 127.0.0.1, bearer token──▶ extension (vscode API)
```

- **Extension** (`dist/extension.js`) runs in the extension host of each Bob window and has full access to the `vscode` API. It listens on a loopback port and requires a random token for every request.
- **MCP server** (`dist/bridge.js`) is a small stdio process that Bob starts. It contains no editor logic. It forwards each tool call to the extension in the matching window, which it selects by workspace folder.

## Requirements

- IBM Bob IDE, or any editor based on VS Code 1.93 or later

The MCP server runs on the runtime that ships with Bob.

## Install

Install the extension. The extension configures everything else when it starts.

**In the editor:** open the Extensions view, click **More actions > Install from VSIX**, and select `ibm-bob-bridge-0.1.1.vsix`.

**From a terminal:** run the `bobide` command.

macOS and Linux:

```bash
bobide --install-extension ibm-bob-bridge-0.1.1.vsix
```

On macOS, if `bobide` is not on your `PATH`, run it from the application bundle:

```bash
"/Applications/IBM Bob.app/Contents/Resources/app/bin/bobide" --install-extension ibm-bob-bridge-0.1.1.vsix
```

Windows (PowerShell, from the folder that contains the `.vsix` file):

```powershell
bobide --install-extension .\ibm-bob-bridge-0.1.1.vsix
```

If `bobide` is not recognized on Windows, install from the Extensions view, or add the `bin` folder of your IBM Bob installation to the `PATH`.

### What happens on first start

When the extension starts, it sets up Bob automatically:

1. It adds an `ibm-bob-bridge` entry to `~/.bob/settings/mcp.json`. Every other server in that file stays as it is. The entry points to the runtime that ships with Bob and to the installed extension folder, so each user gets an entry that matches their own machine.
2. It creates the `/bridge` and `/ibm-bob-bridge` slash commands in `~/.bob/commands/`.
3. It shows a notification when setup finishes.

Bob reloads `mcp.json` when the file changes. Open a new chat, and the tools are available. The extension repeats this check on every start, so the entry stays correct after an extension update or a Bob update.

On Windows, `~` is your user profile folder:

| File | Location |
| --- | --- |
| MCP server entry | `%USERPROFILE%\.bob\settings\mcp.json` |
| Slash commands | `%USERPROFILE%\.bob\commands\` |
| Access token files | `%USERPROFILE%\.bob\ibm-bob-bridge\instances\<pid>.json` |

## Use

In a Bob chat, type `/bridge` (or `/ibm-bob-bridge`), and then describe what you want. For example:

```
/bridge open a terminal and run npm test
```

Type `/bridge` alone to check the connection. Bob reports the editor name, the workspace folders, and the open terminals.

Bob runs the commands in a terminal you can see in the editor.

## Commands

Run these from the Command Palette.

| Command | Description |
| --- | --- |
| **IBM Bob Bridge: Register with Bob** | Runs setup again. It adds or updates the `ibm-bob-bridge` entry in `~/.bob/settings/mcp.json` and refreshes the slash commands. |
| **IBM Bob Bridge: Copy MCP Server Config** | Copies the MCP server configuration to the clipboard, for a project-level `.bob/mcp.json`. |
| **IBM Bob Bridge: Show Connection Info** | Shows the loopback port and the location of the access token. |

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `ibmBobBridge.port` | `0` | Loopback port for the extension server. A value of `0` selects a free port. |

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

Read-only tools are pre-approved. Bob asks for confirmation before it runs a tool that changes state.

All line and character positions are 0-based, as in the VS Code API.

## Security

The extension is designed for local use by a single user. It grants the Bob agent the same access to the editor that you have.

- The server binds to `127.0.0.1` only. Every request requires a random 256-bit bearer token, which the server compares in constant time.
- The server rejects requests that have a non-loopback `Host` header, which prevents DNS rebinding. It also rejects any request that has an `Origin` header, which excludes browsers.
- The token is stored in `~/.bob/ibm-bob-bridge/instances/<pid>.json`. The directory has mode `0700` and the file has mode `0600`. The extension removes the file when the window closes.
- `open_external` opens only `http` and `https` URLs.

> **Important:** Anyone who can read the token file can run commands as you. The tools `vscode_api`, `command_execute`, and `terminal_*` are intentionally unrestricted. Keep them out of `alwaysAllow`.

## Limitations

- `terminal_run` captures output only when shell integration is active. Shell integration supports bash, zsh, fish, and PowerShell. Without it, the command is sent to the terminal, but its output is not captured.
- `debug_stop` stops the active session only. The VS Code API cannot stop a session by ID.
- When several windows are open, the MCP server selects the window whose workspace folder contains its working directory. To select a window explicitly, set the `IBM_BOB_BRIDGE_WORKSPACE` environment variable. If no window matches, it uses the most recently started window.

  macOS and Linux: `export IBM_BOB_BRIDGE_WORKSPACE=/path/to/project`

  Windows PowerShell: `$env:IBM_BOB_BRIDGE_WORKSPACE = "C:\path\to\project"`. To keep the value for future sessions, run `setx IBM_BOB_BRIDGE_WORKSPACE "C:\path\to\project"`.

## Troubleshooting

| Symptom | Resolution |
| --- | --- |
| `/bridge` is missing from the slash menu. | Run **IBM Bob Bridge: Register with Bob**, and then open a new chat. Confirm that `~/.bob/commands/bridge.md` exists. |
| The agent does not list the `ibm-bob-bridge` tools. | Run **IBM Bob Bridge: Register with Bob**, and then open a new chat. Confirm that `~/.bob/settings/mcp.json` contains an `ibm-bob-bridge` entry and that the server is enabled in the Bob MCP settings. |
| The agent reports that no Bob window was found. | Confirm that the extension is installed and enabled, and then reload the window. |
| Setup reports that `mcp.json` is not valid JSON. | Correct the file, and then run **IBM Bob Bridge: Register with Bob**. Alternatively, run **IBM Bob Bridge: Copy MCP Server Config** and paste the result into the file. |
| Extension errors are not visible. | Open **View > Output**, and then select **IBM Bob Bridge**. |

## Build from source

```bash
npm install
npm run package
```

The `package` script runs the type check, builds both bundles, and creates `ibm-bob-bridge-<version>.vsix`. The same commands work in PowerShell and Command Prompt.

## Development

```bash
npm run typecheck   # type check
npm run build       # build dist/extension.js and dist/bridge.js
npm run watch       # rebuild on change
npm test            # build, then run the tests
```

## License

MIT. See the `LICENSE` file in the package.
