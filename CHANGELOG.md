# Changelog

## [1.1.0] - 2026-04-27

### Fixed
- Search result snippets now show text **centred around the actual match**, not just the first 200 characters — the matched word is always visible
- Match text is highlighted with precise character ranges from Fuse.js (not just regex-guessing)
- Duplicate messages caused by JSONL delta overlap are now deduplicated via `requestId`
- `TOOL` action markers no longer appear as raw text in search snippets

### Improved
- **Fonts**: Code blocks now prefer `Menlo` / `SF Mono` on macOS for crisp rendering; inline code uses a softer lavender-blue colour
- **Colour scheme**: Deeper code block backgrounds, fresher tool-action colours (emerald, sky, amber)
- **Search results**: Each result card shows the session title it belongs to
- **All messages highlighted**: When opening a chat session from a search result, every occurrence of the query is highlighted across all messages, not just the matched one
- **Incremental loading cache**: `state.vscdb` sqlite3 queries and JSONL file parsing are cached by file modification time — subsequent Refresh calls only re-process files that have actually changed, making refresh much faster for large history stores

## [1.0.0] - Initial release

- Fuzzy content search across all Copilot chat history
- Session title search
- Chat viewer with syntax-highlighted code, Markdown rendering, file chips
- Archive/active/deleted session tracking synced with VS Code state
- Export sessions to Markdown or HTML
- Incremental refresh with file-system watchers
- Custom storage path setting for VS Code Insiders / portable installs
