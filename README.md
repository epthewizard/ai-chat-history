# AI Chat History

Browse, search, copy, and export local AI chat histories from VS Code. The extension runs entirely on your machine and does not send chat content to any external service.

Supported sources:

- GitHub Copilot Chat in VS Code
- OpenAI Codex
- Claude Code

Gemini is not included. If you want to save Gemini CLI chats, run `/chat save <filename>` inside your Gemini chat.

> Built on the foundation of [copilot-chat-history-search](https://github.com/jeevananthamp16/copilot-chat-history-search) and extended for multiple local AI chat stores.

## Features

- Fuzzy search across chat content with highlighted results
- Source filter for Copilot, Codex, and Claude Code
- Recent Chats tree grouped by date
- Rich chat viewer with Markdown, syntax-highlighted code, tables, and clickable file links
- Copy a full session as Markdown
- Export one session or all sessions to Markdown/HTML
- Drag sessions from the tree into Copilot Chat or an editor as context
- Local-only indexing with no telemetry or cloud sync

## Source Storage

| Source | macOS/Linux | Windows |
|---|---|---|
| Copilot | VS Code User storage: `~/Library/Application Support/Code/User`, `~/.config/Code/User`, or equivalent | `%APPDATA%\Code\User` |
| Codex | `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` | `%USERPROFILE%\.codex\sessions\YYYY\MM\DD\rollout-*.jsonl` |
| Claude Code | `~/.claude/projects/<encoded-project-path>/<uuid>.jsonl` | `%USERPROFILE%\.claude\projects\<encoded-project-path>\<uuid>.jsonl` |

Claude Code project folders encode a path by replacing slashes with dashes. For example, `/Users/Eric/fullcount` becomes `-Users-Eric-fullcount`.

## Usage

1. Open the **AI Chat History** activity bar view.
2. Use **Search** to search message content or session titles.
3. Use the source dropdown at the top of Search to switch between Copilot, Codex, Claude, or all sources.
4. In **Recent Chats**, click the top source/count row or use `AI Chat History: Select Source` from the Command Palette to switch sources.
5. Click any session or search result to open it in the built-in viewer.

Copilot is the default source so existing Copilot-only workflows keep behaving as before.

## Commands

| Command | Description |
|---|---|
| `AI Chat History: Search` | Open/search chat history |
| `AI Chat History: Select Source` | Switch between Copilot, Codex, Claude, and all sources |
| `AI Chat History: Refresh Index` | Re-index local chat history |
| `Copy Session to Clipboard` | Copy a session as Markdown |
| `Export Session to Markdown` | Save a session as Markdown or HTML |
| `AI Chat History: Export All Sessions` | Bulk export sessions |

Keyboard shortcut:

- macOS: `Cmd+Alt+H`
- Windows/Linux: `Ctrl+Alt+H`

## Settings

Settings are under **Settings → Extensions → AI Chat History**.

| Setting | Default | Description |
|---|---|---|
| `copilotChatHistory.storagePath` | empty | Optional custom VS Code User storage path for Copilot history |
| `copilotChatHistory.maxResults` | `100` | Maximum search results |
| `copilotChatHistory.fuzzyThreshold` | `0.4` | Search sensitivity, where `0` is exact and `1` is loose |

The setting keys keep the original `copilotChatHistory.*` namespace for compatibility.

## SQLite Requirement

Codex and Claude Code history are plain JSONL files and do not need SQLite.

Copilot archive/title sync reads VS Code's `state.vscdb` files. Those are SQLite databases, and VS Code often writes them in WAL mode. This extension uses the system `sqlite3` CLI because it can read the live database plus WAL data correctly.

| Platform | SQLite status |
|---|---|
| macOS | Usually pre-installed |
| Linux | Usually available, or install with your package manager such as `sudo apt install sqlite3` |
| Windows | Install SQLite manually from [sqlite.org/download.html](https://sqlite.org/download.html), then add it to `PATH` |

If `sqlite3` is missing, the extension can still parse Copilot session files, but Copilot archive state and some generated titles may be less accurate.

## Local Development And Testing

Install dependencies and build:

```bash
npm install
npm run compile
```

Run locally in VS Code:

1. Open this repository in VS Code.
2. Press `F5`.
3. A new **Extension Development Host** window opens.
4. Open the **AI Chat History** activity bar view.
5. Use **View → Output** and select the extension output channel if you need logs.

Package and install locally:

```bash
npm run compile
npm run package
code --install-extension ai-chat-history-1.2.0.vsix
```

You can also install the VSIX through VS Code:

1. Open Extensions.
2. Choose `...` → **Install from VSIX...**
3. Select the generated `.vsix`.
4. Reload VS Code.

## Install Directly From GitHub

Until a Marketplace release is available, install from GitHub by cloning and packaging locally:

```bash
git clone https://github.com/epthewizard/copilot-chat-history-search.git
cd copilot-chat-history-search
npm install
npm run compile
npm run package
code --install-extension ai-chat-history-1.2.0.vsix
```

If the repository publishes `.vsix` files on GitHub Releases, download the latest `.vsix` and run:

```bash
code --install-extension path/to/ai-chat-history-1.2.0.vsix
```

## Privacy

AI Chat History reads local files from your machine and builds an in-memory search index. It does not upload chat content, use external APIs, or add telemetry.

## Troubleshooting

Run `AI Chat History: Refresh Index` after installing or after switching between VS Code windows.

If Copilot archive status looks wrong, check that `sqlite3` is installed and available on `PATH`.

If Codex or Claude Code sessions do not appear, confirm the expected folders exist:

```bash
ls ~/.codex/sessions
ls ~/.claude/projects
```

## License

MIT
