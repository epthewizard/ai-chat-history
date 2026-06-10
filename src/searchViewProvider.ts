import * as vscode from 'vscode';
import { ChatHistoryProvider, ChatMessage, ChatSource } from './chatHistoryProvider';
import { ChatViewerPanel } from './chatViewerPanel';

export class SearchViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'copilotChatHistory.searchView';
    
    private _view?: vscode.WebviewView;
    private _lastQuery: string = '';

    constructor(
        private readonly _extensionUri: vscode.Uri,
        private readonly chatHistoryProvider: ChatHistoryProvider,
        private readonly onSourceChanged?: () => void
    ) {}

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken,
    ) {
        this._view = webviewView;

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._extensionUri]
        };

        webviewView.webview.html = this._getHtmlForWebview(webviewView.webview);

        webviewView.webview.onDidReceiveMessage(async data => {
            switch (data.type) {
                case 'ready':
                    // Webview JS has loaded — safe to send initial stats now
                    this.updateStats();
                    break;
                case 'search':
                    this._lastQuery = data.query;
                    const rawResults = this.chatHistoryProvider.search(data.query);
                    // Enrich with session title so result cards can show context
                    const results = rawResults.map(r => {
                        const sess = this.chatHistoryProvider.getSessionById(r.sessionId);
                        return { ...r, sessionTitle: sess?.title || '' };
                    });
                    this.updateResults(results as any[], data.query);
                    break;
                case 'titleSearch':
                    const sessions = this.chatHistoryProvider.searchSessionsByTitle(data.query);
                    this.updateSessionResults(sessions, data.query);
                    break;
                case 'openMessage': {
                    const msg = data.message as ChatMessage;
                    const session = this.chatHistoryProvider.getSessionByMessage(msg);
                    if (session && this._view) {
                        const highlightIdx = session.messages.findIndex(m =>
                            m.content === msg.content && m.timestamp === msg.timestamp
                        );
                        this._view.webview.postMessage({
                            type: 'showChat',
                            session,
                            query: this._lastQuery,
                            highlightIdx
                        });
                    }
                    break;
                }
                case 'popoutMessage': {
                    const msg = data.message as ChatMessage;
                    const session = this.chatHistoryProvider.getSessionByMessage(msg);
                    if (session) {
                        const highlightIdx = session.messages.findIndex(m =>
                            m.content === msg.content && m.timestamp === msg.timestamp
                        );
                        ChatViewerPanel.show(session, msg, highlightIdx);
                    }
                    break;
                }
                case 'openSession': {
                    const fullSession = this.chatHistoryProvider.getSessionById(data.session.id) || data.session;
                    if (this._view) {
                        this._view.webview.postMessage({
                            type: 'showChat',
                            session: fullSession,
                            query: this._lastQuery,
                            highlightIdx: -1
                        });
                    }
                    break;
                }
                case 'popoutSession': {
                    const fullSession = this.chatHistoryProvider.getSessionById(data.session.id) || data.session;
                    ChatViewerPanel.show(fullSession, undefined, data.highlightIdx ?? -1);
                    break;
                }
                case 'openFile':
                    this._openFile(data.path, data.line ? parseInt(data.line) : undefined);
                    break;
                case 'refresh':
                    await this.chatHistoryProvider.refresh();
                    this.updateStats();
                    this.onSourceChanged?.();
                    break;
                case 'setSource':
                    this.chatHistoryProvider.setActiveSource(data.source as ChatSource);
                    this.updateStats();
                    this.onSourceChanged?.();
                    break;
            }
        });
    }

    public updateResults(results: ChatMessage[], query: string): void {
        if (this._view) {
            this._view.webview.postMessage({ 
                type: 'results', 
                results: results,
                query: query
            });
        }
    }

    public updateSessionResults(sessions: any[], query: string): void {
        if (this._view) {
            this._view.webview.postMessage({ 
                type: 'sessionResults', 
                sessions: sessions,
                query: query
            });
        }
    }

    public updateStats(): void {
        if (this._view) {
            this._view.webview.postMessage({ 
                type: 'stats', 
                sessions: this.chatHistoryProvider.getSessionCount(),
                messages: this.chatHistoryProvider.getMessageCount(),
                activeSource: this.chatHistoryProvider.getActiveSource(),
                sources: this.chatHistoryProvider.getAvailableSources()
            });
        }
    }

    public showSession(session: any, highlightMessage?: any): void {
        const highlightIdx = highlightMessage
            ? session.messages.findIndex((m: any) =>
                m.content === highlightMessage.content && m.timestamp === highlightMessage.timestamp)
            : -1;
        if (this._view) {
            this._view.show(true);
            this._view.webview.postMessage({
                type: 'showChat',
                session,
                query: this._lastQuery,
                highlightIdx
            });
        }
    }

    private _openFile(filePath: string, lineNumber?: number): void {
        // Strip file:// prefix if present
        const cleanPath = filePath.startsWith('file://') ? decodeURIComponent(filePath.replace(/^file:\/\//, '')) : filePath;
        let uri: vscode.Uri;
        if (cleanPath.startsWith('/')) {
            uri = vscode.Uri.file(cleanPath);
        } else if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
            uri = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, cleanPath);
        } else {
            uri = vscode.Uri.file(cleanPath);
        }
        vscode.workspace.openTextDocument(uri).then(doc => {
            const options: vscode.TextDocumentShowOptions = {};
            if (lineNumber && lineNumber > 0) {
                const pos = new vscode.Position(lineNumber - 1, 0);
                options.selection = new vscode.Range(pos, pos);
            }
            vscode.window.showTextDocument(doc, options);
        }, () => {
            vscode.window.showWarningMessage(`Could not open file: ${cleanPath}`);
        });
    }

    private _getHtmlForWebview(webview: vscode.Webview): string {
        const scriptUri = webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, 'media', 'webview.js')
        );
        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src ${webview.cspSource}; img-src ${webview.cspSource} https: data:;">
<title>Chat History Search</title>
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-sideBar-background);
    height: 100vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
}

/* ─── SEARCH PAGE ─── */
#search-page { display: flex; flex-direction: column; height: 100%; overflow: hidden; }
.search-header { padding: 8px; flex-shrink: 0; }
.source-row { display: flex; gap: 6px; align-items: center; margin-bottom: 6px; }
.source-select {
    width: 100%; padding: 4px 8px;
    border: 1px solid var(--vscode-input-border);
    background: var(--vscode-dropdown-background, var(--vscode-input-background));
    color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
    border-radius: 3px; font-family: var(--vscode-font-family);
    font-size: 11px;
}
.source-select:focus { outline: none; border-color: var(--vscode-focusBorder); }
.toggle-row { display: flex; gap: 4px; margin-bottom: 6px; }
.toggle-btn {
    flex: 1; padding: 4px 8px; font-size: 11px;
    border: 1px solid var(--vscode-input-border);
    background: var(--vscode-input-background);
    color: var(--vscode-foreground); cursor: pointer; border-radius: 3px;
    font-family: var(--vscode-font-family);
}
.toggle-btn.active {
    background: var(--vscode-button-background);
    color: var(--vscode-button-foreground);
    border-color: var(--vscode-button-background);
}
.search-input {
    width: 100%; padding: 6px 10px;
    border: 1px solid var(--vscode-input-border);
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    border-radius: 3px; font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
}
.search-input:focus { outline: none; border-color: var(--vscode-focusBorder); }
.search-input::placeholder { color: var(--vscode-input-placeholderForeground); }
.stats-bar {
    padding: 4px 8px; font-size: 11px;
    color: var(--vscode-descriptionForeground);
    display: flex; justify-content: space-between; align-items: center; flex-shrink: 0;
}
.refresh-btn { background: none; border: none; color: var(--vscode-textLink-foreground); cursor: pointer; font-size: 11px; padding: 2px 4px; }
#results-list { flex: 1; overflow-y: auto; padding: 4px 8px 8px; }
.results-count { font-size: 11px; color: var(--vscode-descriptionForeground); margin-bottom: 6px; padding: 0 2px; }
.hint { padding: 20px 8px; text-align: center; color: var(--vscode-descriptionForeground); font-size: 12px; line-height: 1.6; }

/* Result cards */
.result-item {
    padding: 9px 11px; margin-bottom: 7px; border-radius: 6px; cursor: pointer;
    background: var(--vscode-list-inactiveSelectionBackground, var(--vscode-editor-background));
    border-left: 3px solid transparent; transition: background 0.1s;
    border: 1px solid var(--vscode-widget-border, #3a3a3a);
    border-left-width: 3px;
}
.result-item:hover { background: var(--vscode-list-hoverBackground); }
.result-item.user  { border-left-color: #569cd6; }
.result-item.assistant { border-left-color: #c586c0; }
.result-topline, .session-topline { display: flex; align-items: center; gap: 6px; }
.result-role { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.6px; margin-bottom: 4px; }
.result-role.user { color: #569cd6; }
.result-role.assistant { color: #c586c0; }
.popout-btn {
    margin-left: auto; flex-shrink: 0; width: 22px; height: 22px;
    display: inline-flex; align-items: center; justify-content: center;
    border: 1px solid transparent; border-radius: 3px;
    background: transparent; color: var(--vscode-descriptionForeground);
    cursor: pointer; font-size: 13px; line-height: 1;
}
.popout-btn:hover {
    color: var(--vscode-foreground);
    background: var(--vscode-toolbar-hoverBackground, var(--vscode-list-hoverBackground));
    border-color: var(--vscode-input-border);
}
.result-snippet {
    font-size: 12px; line-height: 1.5; word-break: break-word;
    display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
    color: var(--vscode-foreground); opacity: 0.85;
}
.result-snippet mark { background: rgba(255,215,0,0.4); color: #000; padding: 0 1px; border-radius: 2px; }
.result-session { font-size: 10.5px; color: #7aa2f7; margin-top: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; opacity: 0.9; }
.result-meta { font-size: 10px; color: var(--vscode-descriptionForeground); margin-top: 4px; }

/* Session cards */
.session-item {
    padding: 9px 11px; margin-bottom: 7px; border-radius: 6px; cursor: pointer;
    background: var(--vscode-list-inactiveSelectionBackground, var(--vscode-editor-background));
    border: 1px solid var(--vscode-widget-border, #3a3a3a);
    border-left: 3px solid #4ec9b0; transition: background 0.1s;
}
.session-item:hover { background: var(--vscode-list-hoverBackground); }
.session-item-title { font-size: 12px; font-weight: 600; margin-bottom: 3px; min-width: 0; flex: 1; }
.session-item-title mark { background: rgba(255,215,0,0.4); color: #000; padding: 0 1px; border-radius: 2px; }
.session-item-meta { font-size: 10px; color: var(--vscode-descriptionForeground); }

/* ─── CHAT PAGE ─── */
#chat-page { display: none; flex-direction: column; height: 100%; overflow: hidden; }
.chat-nav {
    display: flex; align-items: center; gap: 8px; padding: 6px 8px; flex-shrink: 0;
    background: var(--vscode-editor-background);
    border-bottom: 1px solid var(--vscode-panel-border, #404040);
}
.back-btn {
    background: none; border: 1px solid var(--vscode-input-border);
    color: var(--vscode-foreground); cursor: pointer; font-size: 11px;
    padding: 3px 8px; border-radius: 3px; white-space: nowrap;
    font-family: var(--vscode-font-family);
}
.back-btn:hover { background: var(--vscode-list-hoverBackground); }
.chat-popout-btn {
    background: none; border: 1px solid var(--vscode-input-border);
    color: var(--vscode-foreground); cursor: pointer; font-size: 12px;
    width: 26px; height: 24px; border-radius: 3px; flex-shrink: 0;
    font-family: var(--vscode-font-family);
}
.chat-popout-btn:hover { background: var(--vscode-list-hoverBackground); }
.chat-session-title {
    font-size: 12px; font-weight: 600; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; flex: 1;
}
.messages-container { flex: 1; overflow-y: auto; padding: 10px 10px 16px; }

/* Message layout */
.message { margin-bottom: 14px; border-radius: 8px; overflow: hidden; border: 1px solid var(--vscode-widget-border, #454545); }
.msg-header { display: flex; align-items: center; gap: 6px; padding: 6px 12px; font-size: 11px; font-weight: 700; letter-spacing: 0.02em; }
.message.user .msg-header { background: rgba(86,156,214,0.15); color: #569cd6; border-bottom: 1px solid rgba(86,156,214,0.2); }
.message.assistant .msg-header { background: rgba(197,134,192,0.12); color: #c586c0; border-bottom: 1px solid rgba(197,134,192,0.18); }
.msg-icon { font-size: 14px; line-height: 1; }
.msg-name { font-size: 11px; font-weight: 700; }
.msg-time { font-weight: 400; color: var(--vscode-descriptionForeground); font-size: 10px; margin-left: auto; }
.msg-body {
    padding: 12px 14px; font-size: 13px; line-height: 1.75;
    font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif);
    background: var(--vscode-editor-background); word-break: break-word;
}
.message.user .msg-body { border-left: 3px solid #569cd6; }
.message.assistant .msg-body { border-left: 3px solid #c586c0; }
.message.highlighted { outline: 2px solid #ffd700; outline-offset: -1px; border-radius: 8px; }
.msg-body mark { background: rgba(255,215,0,0.35); color: inherit; padding: 0 1px; border-radius: 2px; outline: 1px solid rgba(255,215,0,0.6); }

/* Code blocks */
.code-block { margin: 10px 0; border-radius: 8px; overflow: hidden; background: #11121a; border: 1px solid #2a2b3d; }
.code-header {
    display: flex; justify-content: space-between; align-items: center;
    padding: 5px 12px; background: #1a1b26; border-bottom: 1px solid #2a2b3d;
}
.code-lang { font-size: 10px; color: #7aa2f7; font-family: 'Menlo', 'SF Mono', 'Cascadia Code', 'Consolas', monospace; text-transform: uppercase; letter-spacing: 0.08em; font-weight: 600; }
.copy-code-btn {
    background: transparent; border: 1px solid #444; color: #767676;
    padding: 2px 8px; font-size: 10px; cursor: pointer; border-radius: 3px;
    font-family: var(--vscode-font-family);
    transition: color 0.1s, border-color 0.1s, background 0.1s;
}
.copy-code-btn:hover { color: #ddd; border-color: #888; background: rgba(255,255,255,0.06); }
pre { margin: 0; padding: 12px 14px; overflow-x: auto; }
pre code { font-family: 'Menlo', 'SF Mono', 'Cascadia Code', 'Consolas', 'Courier New', monospace; font-size: 12.5px; color: #d4d4d4; line-height: 1.6; display: block; }
code.inline {
    background: rgba(100,140,220,0.13); padding: 1px 6px; border-radius: 4px;
    font-family: 'Menlo', 'SF Mono', 'Cascadia Code', 'Consolas', monospace; font-size: 12px;
    color: #a8c7fa; border: 1px solid rgba(168,199,250,0.18);
}

/* File chips */
.file-link {
    display: inline-flex; align-items: center; gap: 5px; cursor: pointer;
    background: rgba(30,30,30,0.7); color: #9cdcfe;
    padding: 2px 7px 2px 5px; border-radius: 4px; font-size: 11px;
    font-family: 'Menlo', 'SF Mono', 'Cascadia Code', 'Consolas', monospace;
    border: 1px solid rgba(156,220,254,0.2); white-space: nowrap;
    vertical-align: middle; margin: 1px 2px;
    transition: background 0.12s, border-color 0.12s;
}
.file-link:hover { background: rgba(156,220,254,0.12); border-color: rgba(156,220,254,0.45); }
.file-ext-dot { width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; }

/* Tool action rows */
.tool-action {
    display: flex; align-items: baseline; gap: 6px;
    font-size: 11.5px; padding: 3px 6px; margin: 3px 0; border-radius: 4px;
    line-height: 1.5; border-left: 2px solid transparent;
}
.tool-icon { font-size: 10px; flex-shrink: 0; position: relative; top: 0px; }
.tool-text { word-break: break-word; }
.tool-terminal { color: #34d399; background: rgba(52,211,153,0.07); border-left-color: #34d399; }
.tool-read     { color: #7dd3fc; background: rgba(125,211,252,0.07); border-left-color: #7dd3fc; }
.tool-edit     { color: #fbbf24; background: rgba(251,191,36,0.07); border-left-color: #fbbf24; }
.tool-todo     { color: #86efac; background: rgba(134,239,172,0.07); border-left-color: #86efac; }
.tool-generic  { color: var(--vscode-descriptionForeground); background: rgba(128,128,128,0.06); }

/* Empty response indicator */
.empty-response {
    font-size: 11px; font-style: italic; color: #666; padding: 6px 0;
}
.message.empty-msg { opacity: 0.6; }

/* Markdown in msg-body */
.msg-body p { margin: 0 0 8px; } .msg-body p:last-child { margin-bottom: 0; }
.msg-body ul, .msg-body ol { padding-left: 20px; margin: 5px 0 8px; }
.msg-body li { margin: 4px 0; }
.msg-body h1, .msg-body h2, .msg-body h3, .msg-body h4 { color: #4fc1ff; margin: 12px 0 5px; font-weight: 600; }
.msg-body h1 { font-size: 14px; border-bottom: 1px solid #333; padding-bottom: 4px; }
.msg-body h2 { font-size: 13px; }
.msg-body h3 { font-size: 12.5px; }
.msg-body h4 { font-size: 12px; }
.msg-body strong { color: #e2e2e2; font-weight: 600; }
.msg-body em { color: #dcdcaa; font-style: italic; }
.msg-body del { opacity: 0.5; }
.msg-body a { color: #4fc1ff; text-decoration: none; }
.msg-body a:hover { text-decoration: underline; }
.msg-body blockquote { border-left: 3px solid #4ec9b0; padding: 4px 10px; margin: 8px 0; color: #9cdcfe; background: rgba(78,201,176,0.06); border-radius: 0 4px 4px 0; }
.msg-body hr { border: none; border-top: 1px solid #333; margin: 12px 0; }
.msg-body table { border-collapse: collapse; width: 100%; font-size: 12px; margin: 8px 0; border-radius: 4px; overflow: hidden; }
.msg-body th, .msg-body td { border: 1px solid #3a3a3a; padding: 5px 10px; }
.msg-body th { background: #2d2d30; color: #4fc1ff; font-weight: 600; }

::-webkit-scrollbar { width: 6px; height: 6px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: #424242; border-radius: 3px; }
</style>
</head>
<body>

<!-- SEARCH PAGE -->
<div id="search-page">
    <div class="search-header">
        <div class="source-row">
            <select id="sourceSelect" class="source-select" aria-label="Chat source">
                <option value="all">All sources</option>
                <option value="copilot">Copilot</option>
                <option value="codex">Codex</option>
                <option value="claude">Claude</option>
            </select>
        </div>
        <div class="toggle-row">
            <button class="toggle-btn active" id="contentBtn">Content</button>
            <button class="toggle-btn" id="titleBtn">Session Title</button>
        </div>
        <input type="text" id="searchInput" class="search-input" placeholder="Search chat content..." autofocus>
    </div>
    <div class="stats-bar">
        <span id="statsText">Loading...</span>
        <button class="refresh-btn" id="refreshBtn">&#8635; Refresh</button>
    </div>
    <div id="results-list">
        <div class="hint">Type to search your Copilot chat history.</div>
    </div>
</div>

<!-- CHAT PAGE -->
<div id="chat-page">
    <div class="chat-nav">
        <button class="back-btn" id="backBtn">&#8592; Results</button>
        <span class="chat-session-title" id="chatTitle"></span>
        <button class="chat-popout-btn" id="popoutChatBtn" title="Open in editor tab">&#8599;</button>
    </div>
    <div class="messages-container" id="msgContainer"></div>
</div>

<script src="${scriptUri}"></script>
</body>
</html>`;
    }
}
