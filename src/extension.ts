import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { ChatHistoryProvider, ChatSession, ChatMessage, ChatSource, setExtensionPath } from './chatHistoryProvider';
import { HistoryTreeProvider, ChatTreeItem } from './historyTreeProvider';
import { SearchViewProvider } from './searchViewProvider';
import { ChatViewerPanel } from './chatViewerPanel';

let chatHistoryProvider: ChatHistoryProvider;
let historyTreeProvider: HistoryTreeProvider;
let searchViewProvider: SearchViewProvider;
let stateDbWatchers: fs.FSWatcher[] = [];
let refreshDebounceTimer: NodeJS.Timeout | null = null;
let lastRefreshTime = 0;

export function activate(context: vscode.ExtensionContext) {
    console.log('AI Chat History is now active');

    // Set extension path for WASM file loading
    setExtensionPath(context.extensionPath);

    // Initialize providers
    chatHistoryProvider = new ChatHistoryProvider();
    historyTreeProvider = new HistoryTreeProvider(chatHistoryProvider);
    searchViewProvider = new SearchViewProvider(context.extensionUri, chatHistoryProvider, () => {
        historyTreeProvider.refresh();
    });

    // Register tree view
    const treeView = vscode.window.createTreeView('copilotChatHistory.historyView', {
        treeDataProvider: historyTreeProvider,
        showCollapseAll: true,
        dragAndDropController: historyTreeProvider
    });

    // Register webview provider for search
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider(
            'copilotChatHistory.searchView',
            searchViewProvider
        )
    );

    // Register commands
    context.subscriptions.push(
        vscode.commands.registerCommand('copilotChatHistory.search', async () => {
            const query = await vscode.window.showInputBox({
                prompt: 'Search chat history',
                placeHolder: 'Enter search term (e.g., mermaid diagram)'
            });
            
            if (query) {
                const results = chatHistoryProvider.search(query);
                if (results.length === 0) {
                    vscode.window.showInformationMessage(`No results found for "${query}"`);
                } else {
                    // Show results in quick pick
                    const items = results.map(r => ({
                        label: `$(comment) ${r.preview.substring(0, 80)}...`,
                        description: new Date(r.timestamp).toLocaleString(),
                        detail: `Session: ${r.sessionId} | Role: ${r.role}`,
                        session: r
                    }));
                    
                    const selected = await vscode.window.showQuickPick(items, {
                        placeHolder: `${results.length} results found`,
                        matchOnDescription: true,
                        matchOnDetail: true
                    });
                    
                    if (selected) {
                        // Show full message in a new document
                        showChatMessage(selected.session);
                    }
                }
            }
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('copilotChatHistory.refresh', async () => {
            vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: 'Refreshing chat history index...',
                cancellable: false
            }, async () => {
                await chatHistoryProvider.refresh();
                historyTreeProvider.refresh();
            });
            vscode.window.showInformationMessage('Chat history index refreshed');
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('copilotChatHistory.selectSource', async () => {
            const sources = chatHistoryProvider.getAvailableSources();
            const selected = await vscode.window.showQuickPick(
                sources.map(source => ({
                    label: source.label,
                    description: `${source.sessions} sessions · ${source.messages} messages`,
                    source: source.id
                })),
                { placeHolder: 'Select chat history source' }
            );

            if (!selected) return;

            chatHistoryProvider.setActiveSource(selected.source as ChatSource);
            historyTreeProvider.refresh();
            searchViewProvider.updateStats();
        })
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('copilotChatHistory.openChat', async (item: ChatTreeItem | ChatMessage) => {
            // Handle both TreeItem and direct ChatMessage
            const message = (item as ChatTreeItem).message || (item as ChatMessage);
            if (!message) return;
            
            // Get the session to show full context with highlighted message
            const session = chatHistoryProvider.getSessionByMessage(message as ChatMessage);
            if (session) {
                // Show in sidebar search view with message highlighted
                searchViewProvider.showSession(session, message as ChatMessage);
            } else {
                searchViewProvider.showSession({
                    id: '',
                    title: '',
                    timestamp: 0,
                    messages: [message as ChatMessage],
                    source: (message as ChatMessage).source || 'copilot',
                    isArchived: false,
                    isDeleted: false
                });
            }
        })
    );

    // Open session in chat viewer panel
    context.subscriptions.push(
        vscode.commands.registerCommand('copilotChatHistory.openSession', async (session: any) => {
            if (!session || !session.messages || session.messages.length === 0) {
                vscode.window.showWarningMessage('Session has no messages to display');
                return;
            }
            // Show session in the sidebar search view
            searchViewProvider.showSession(session);
        })
    );

    // Copy single session to clipboard
    context.subscriptions.push(
        vscode.commands.registerCommand('copilotChatHistory.copySession', async (item: ChatTreeItem) => {
            const session = item?.session ?? (item as any);
            if (!session?.messages) {
                vscode.window.showWarningMessage('Select a session to copy');
                return;
            }
            const md = formatSession(session);
            await vscode.env.clipboard.writeText(md);
            vscode.window.showInformationMessage('Session copied to clipboard — paste into Copilot Chat to use as context');
        })
    );

    // Export single session
    context.subscriptions.push(
        vscode.commands.registerCommand('copilotChatHistory.exportSession', async (item: ChatTreeItem) => {
            if (!item?.session) {
                vscode.window.showWarningMessage('Select a session to export');
                return;
            }
            
            // Ask for format
            const format = await vscode.window.showQuickPick(
                ['Markdown (.md)', 'HTML (.html)'],
                { placeHolder: 'Select export format' }
            );
            
            if (!format) return;
            
            if (format.startsWith('Markdown')) {
                await exportSessionToMarkdown(item.session);
            } else if (format.startsWith('HTML')) {
                await exportSessionToHtml(item.session);
            }
        })
    );

    // Export all sessions
    context.subscriptions.push(
        vscode.commands.registerCommand('copilotChatHistory.exportAll', async () => {
            const sessions = chatHistoryProvider.getSessions();
            if (sessions.length === 0) {
                vscode.window.showWarningMessage('No sessions to export');
                return;
            }

            const choice = await vscode.window.showQuickPick(
                ['Export to single file', 'Export to separate files'],
                { placeHolder: `Export ${sessions.length} sessions` }
            );

            if (!choice) return;

            const folder = await vscode.window.showOpenDialog({
                canSelectFolders: true,
                canSelectFiles: false,
                openLabel: 'Select Export Folder'
            });

            if (!folder || !folder[0]) return;

            const exportPath = folder[0].fsPath;
            
            if (choice === 'Export to single file') {
                let content = `# AI Chat History Export\n\n`;
                content += `**Exported:** ${new Date().toLocaleString()}\n`;
                content += `**Sessions:** ${sessions.length}\n\n---\n\n`;
                
                for (const session of sessions) {
                    content += formatSession(session);
                    content += `\n\n`;
                }
                
                const filePath = path.join(exportPath, `ai-chat-history-${Date.now()}.md`);
                fs.writeFileSync(filePath, content);
                vscode.window.showInformationMessage(`Exported to ${filePath}`);
                vscode.workspace.openTextDocument(filePath).then(d => vscode.window.showTextDocument(d));
            } else {
                const dateFolder = path.join(exportPath, `copilot-export-${new Date().toISOString().split('T')[0]}`);
                if (!fs.existsSync(dateFolder)) {
                    fs.mkdirSync(dateFolder, { recursive: true });
                }
                
                for (const session of sessions) {
                    const safeName = (session.title || session.id)
                        .replace(/[^a-z0-9]/gi, '-')
                        .substring(0, 50);
                    const filePath = path.join(dateFolder, `${safeName}.md`);
                    fs.writeFileSync(filePath, formatSession(session));
                }
                
                vscode.window.showInformationMessage(`Exported ${sessions.length} sessions to ${dateFolder}`);
            }
        })
    );

    // Initial index
    chatHistoryProvider.refresh().then(() => {
        historyTreeProvider.refresh();
        const count = chatHistoryProvider.getSessionCount();
        console.log(`Indexed ${count} chat sessions`);
        
        // Setup file watchers after initial refresh
        setupStateDbWatchers(context);
    });

    context.subscriptions.push(treeView);
    
    // Cleanup watchers on deactivation
    context.subscriptions.push({
        dispose: () => {
            cleanupWatchers();
        }
    });
}

/**
 * Get VS Code storage path based on platform
 */
function getVSCodeStoragePath(): string {
    // Check for custom path in settings
    const config = vscode.workspace.getConfiguration('copilotChatHistory');
    const customPath = config.get<string>('storagePath', '');
    
    if (customPath && customPath.trim() !== '') {
        // Expand ~ to home directory
        const expandedPath = customPath.startsWith('~') 
            ? path.join(os.homedir(), customPath.slice(1)) 
            : customPath;
        return expandedPath;
    }
    
    // Detect VS Code Insiders vs stable via URI scheme
    const isInsiders = vscode.env.uriScheme === 'vscode-insiders';
    const codeFolder = isInsiders ? 'Code - Insiders' : 'Code';

    // Use platform-specific defaults
    const platform = process.platform;
    const homeDir = os.homedir();
    
    if (platform === 'darwin') {
        return path.join(homeDir, 'Library', 'Application Support', codeFolder, 'User');
    } else if (platform === 'win32') {
        return path.join(homeDir, 'AppData', 'Roaming', codeFolder, 'User');
    } else {
        return path.join(homeDir, '.config', codeFolder, 'User');
    }
}

/**
 * Setup file watchers on state.vscdb files to detect archive status changes
 */
function setupStateDbWatchers(context: vscode.ExtensionContext): void {
    cleanupWatchers(); // Clear any existing watchers
    
    const vscodePath = getVSCodeStoragePath();
    const workspaceStoragePath = path.join(vscodePath, 'workspaceStorage');
    
    if (!fs.existsSync(workspaceStoragePath)) {
        console.log('[CopilotHistory] workspaceStorage not found, skipping file watchers');
        return;
    }
    
    try {
        const workspaces = fs.readdirSync(workspaceStoragePath);
        let watcherCount = 0;
        
        for (const workspace of workspaces) {
            const stateDbPath = path.join(workspaceStoragePath, workspace, 'state.vscdb');
            
            if (fs.existsSync(stateDbPath)) {
                try {
                    const watcher = fs.watch(stateDbPath, (eventType, filename) => {
                        // Debounce: VS Code makes multiple writes to the database
                        if (refreshDebounceTimer) {
                            clearTimeout(refreshDebounceTimer);
                        }
                        
                        // Only refresh if at least 500ms since last refresh (debounce)
                        const now = Date.now();
                        if (now - lastRefreshTime < 500) {
                            return;
                        }
                        
                        refreshDebounceTimer = setTimeout(async () => {
                            console.log('[CopilotHistory] state.vscdb changed, refreshing...');
                            lastRefreshTime = Date.now();
                            
                            try {
                                await chatHistoryProvider.refresh();
                                historyTreeProvider.refresh();
                                searchViewProvider.updateStats();
                                console.log('[CopilotHistory] Auto-refresh complete');
                            } catch (err) {
                                console.error('[CopilotHistory] Auto-refresh failed:', err);
                            }
                        }, 300); // Wait 300ms after last change before refreshing
                    });
                    
                    stateDbWatchers.push(watcher);
                    watcherCount++;
                } catch (watchErr) {
                    // Silently skip if we can't watch this file (permissions, etc.)
                }
            }
        }
        
        console.log(`[CopilotHistory] Setup ${watcherCount} state.vscdb watchers`);
    } catch (err) {
        console.error('[CopilotHistory] Error setting up file watchers:', err);
    }
}

/**
 * Cleanup all file watchers
 */
function cleanupWatchers(): void {
    for (const watcher of stateDbWatchers) {
        try {
            watcher.close();
        } catch {
            // Ignore close errors
        }
    }
    stateDbWatchers = [];
    
    if (refreshDebounceTimer) {
        clearTimeout(refreshDebounceTimer);
        refreshDebounceTimer = null;
    }
}

/**
 * Try to open a session in native Copilot Chat
 * Returns true if successful, false if fallback is needed
 */
async function tryOpenNativeCopilotChat(sessionId: string): Promise<boolean> {
    try {
        // Method 1: Try VS Code chat commands
        // Focus the Copilot Chat panel first
        try {
            await vscode.commands.executeCommand('workbench.panel.chat.view.copilot.focus');
        } catch {
            // Try alternative command
            try {
                await vscode.commands.executeCommand('github.copilot.openChat');
            } catch {
                // Neither command worked
            }
        }

        // Method 2: Try to restore session via command (VS Code 1.90+)
        try {
            await vscode.commands.executeCommand('workbench.action.chat.open', { sessionId });
            return true;
        } catch {
            // Session restore not available
        }

        // Method 3: Try chat history command to show history panel
        try {
            await vscode.commands.executeCommand('workbench.action.chat.history');
            // Chat history panel opened - user can find their session
            vscode.window.showInformationMessage(`Session ID: ${sessionId.substring(0, 8)}... - Find it in the chat history panel`);
            return true;
        } catch {
            // History command not available
        }

        return false;
    } catch (error) {
        console.log('[CopilotHistory] Failed to open native chat:', error);
        return false;
    }
}

function showChatMessage(msg: ChatMessage) {
    // Get the full session to show all context
    const session = chatHistoryProvider.getSessionByMessage(msg);
    
    if (session && session.messages.length > 1) {
        // Show the full session with all messages
        const content = formatSession(session, msg);
        const doc = vscode.workspace.openTextDocument({
            content,
            language: 'markdown'
        });
        doc.then(d => vscode.window.showTextDocument(d, { preview: true }));
    } else {
        // Show single message
        const doc = vscode.workspace.openTextDocument({
            content: formatMessage(msg),
            language: 'markdown'
        });
        doc.then(d => vscode.window.showTextDocument(d, { preview: true }));
    }
}

function formatSession(session: ChatSession, highlightMessage?: ChatMessage): string {
    let content = `# ${session.title || 'Chat Session'}\n\n`;
    content += `**Session ID:** ${session.id}\n`;
    content += `**Created:** ${new Date(session.timestamp).toLocaleString()}\n`;
    content += `**Messages:** ${session.messages.length}\n\n`;
    content += `---\n\n`;
    
    for (const msg of session.messages) {
        const isHighlighted = highlightMessage && msg.content === highlightMessage.content;
        const marker = isHighlighted ? '→ ' : '';
        const roleLabel = msg.role === 'user' ? '👤 **User**' : '🤖 **Assistant**';
        
        content += `${marker}### ${roleLabel}\n`;
        content += `*${new Date(msg.timestamp).toLocaleTimeString()}*\n\n`;
        content += `${msg.content}\n\n`;
        content += `---\n\n`;
    }
    
    return content;
}

function formatMessage(msg: ChatMessage): string {
    return `# Chat Message

**Session:** ${msg.sessionId}
**Time:** ${new Date(msg.timestamp).toLocaleString()}
**Role:** ${msg.role}

---

${msg.content}

---

*Search for more: Cmd+Alt+H*
`;
}

async function exportSessionToMarkdown(session: ChatSession): Promise<void> {
    const content = formatSession(session);
    const safeName = (session.title || session.id)
        .replace(/[^a-z0-9]/gi, '-')
        .substring(0, 50);
    
    const defaultName = `${safeName}-${Date.now()}.md`;
    
    const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join(process.env.HOME || '', 'Desktop', defaultName)),
        filters: { 'Markdown': ['md'] }
    });
    
    if (uri) {
        fs.writeFileSync(uri.fsPath, content);
        vscode.window.showInformationMessage(`Session exported to ${uri.fsPath}`);
        vscode.workspace.openTextDocument(uri).then(d => vscode.window.showTextDocument(d));
    }
}

async function exportSessionToHtml(session: ChatSession): Promise<void> {
    const content = formatSessionAsHtml(session);
    const safeName = (session.title || session.id)
        .replace(/[^a-z0-9]/gi, '-')
        .substring(0, 50);
    
    const defaultName = `${safeName}-${Date.now()}.html`;
    
    const uri = await vscode.window.showSaveDialog({
        defaultUri: vscode.Uri.file(path.join(process.env.HOME || '', 'Desktop', defaultName)),
        filters: { 'HTML': ['html'] }
    });
    
    if (uri) {
        fs.writeFileSync(uri.fsPath, content);
        vscode.window.showInformationMessage(`Session exported to ${uri.fsPath}`);
        // Open in browser
        vscode.env.openExternal(vscode.Uri.file(uri.fsPath));
    }
}

function formatSessionAsHtml(session: ChatSession, highlightMessage?: ChatMessage): string {
    const escapeHtml = (text: string) => text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    
    // Convert markdown code blocks to HTML
    const formatContent = (text: string) => {
        let result = escapeHtml(text);
        
        // Convert code blocks (```lang\ncode\n```)
        result = result.replace(/```(\w+)?\n([\s\S]*?)```/g, (match, lang, code) => {
            return `<pre class="code-block"><code class="language-${lang || 'text'}">${code}</code></pre>`;
        });
        
        // Convert inline code (`code`)
        result = result.replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>');
        
        // Convert bold (**text**)
        result = result.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        
        // Convert italic (*text*)
        result = result.replace(/\*([^*]+)\*/g, '<em>$1</em>');
        
        // Convert line breaks
        result = result.replace(/\n/g, '<br>');
        
        return result;
    };
    
    let html = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${escapeHtml(session.title || 'Chat Session')}</title>
    <style>
        * { box-sizing: border-box; }
        body {
            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
            max-width: 900px;
            margin: 0 auto;
            padding: 20px;
            background: #1e1e1e;
            color: #d4d4d4;
        }
        h1 {
            color: #569cd6;
            border-bottom: 2px solid #404040;
            padding-bottom: 10px;
        }
        .meta {
            color: #808080;
            font-size: 0.9em;
            margin-bottom: 20px;
        }
        .message {
            margin: 15px 0;
            padding: 15px;
            border-radius: 8px;
            border-left: 4px solid;
        }
        .message.user {
            background: #2d2d30;
            border-color: #569cd6;
        }
        .message.assistant {
            background: #252526;
            border-color: #4ec9b0;
        }
        .message.highlighted {
            background: #3d4752;
            box-shadow: 0 0 10px rgba(86, 156, 214, 0.5);
        }
        .message-header {
            display: flex;
            align-items: center;
            gap: 10px;
            margin-bottom: 10px;
        }
        .role {
            font-weight: bold;
            font-size: 0.95em;
        }
        .role.user { color: #569cd6; }
        .role.assistant { color: #4ec9b0; }
        .timestamp {
            color: #808080;
            font-size: 0.85em;
        }
        .content {
            line-height: 1.6;
        }
        .code-block {
            background: #1e1e1e;
            border: 1px solid #404040;
            border-radius: 4px;
            padding: 10px;
            overflow-x: auto;
            font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
            font-size: 0.9em;
        }
        .inline-code {
            background: #2d2d30;
            padding: 2px 6px;
            border-radius: 3px;
            font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
            font-size: 0.9em;
        }
        hr {
            border: none;
            border-top: 1px solid #404040;
            margin: 20px 0;
        }
        .highlight-marker {
            color: #ffd700;
            font-size: 1.2em;
            margin-right: 5px;
        }
    </style>
</head>
<body>
    <h1>${escapeHtml(session.title || 'Chat Session')}</h1>
    <div class="meta">
        <span><strong>Session ID:</strong> ${session.id}</span><br>
        <span><strong>Created:</strong> ${new Date(session.timestamp).toLocaleString()}</span><br>
        <span><strong>Messages:</strong> ${session.messages.length}</span>
    </div>
    <hr>
`;
    
    let messageIndex = 1;
    for (const msg of session.messages) {
        const isHighlighted = highlightMessage && msg.content === highlightMessage.content && msg.timestamp === highlightMessage.timestamp;
        const highlightClass = isHighlighted ? ' highlighted' : '';
        const roleIcon = msg.role === 'user' ? '👤' : '🤖';
        const marker = isHighlighted ? '<span class="highlight-marker">→</span>' : '';
        const anchorId = isHighlighted ? 'highlighted-message' : `message-${messageIndex}`;
        
        html += `
    <div id="${anchorId}" class="message ${msg.role}${highlightClass}">
        <div class="message-header">
            ${marker}<span class="role ${msg.role}">${roleIcon} ${msg.role === 'user' ? 'User' : 'Assistant'}</span>
            <span class="timestamp">${new Date(msg.timestamp).toLocaleTimeString()}</span>
        </div>
        <div class="content">${formatContent(msg.content)}</div>
    </div>
`;
        messageIndex++;
    }
    
    html += `
    <hr>
    <div class="meta">
        <em>Exported from AI Chat History</em>
    </div>
</body>
</html>`;
    
    return html;
}

/**
 * Show a session with a specific message highlighted
 * Scrolls document to the highlighted message
 */
function showSessionWithHighlight(session: ChatSession, highlightMessage: ChatMessage): void {
    // Find the message index for line calculation
    let lineNumber = 1;
    let foundLine = 6;  // Start after header (title + metadata + separator)
    
    for (const msg of session.messages) {
        const isTarget = msg.content === highlightMessage.content && msg.timestamp === highlightMessage.timestamp;
        if (isTarget) {
            foundLine = lineNumber;
            break;
        }
        // Estimate lines: header (1) + timestamp (1) + content lines + separator (3)
        const contentLines = msg.content.split('\n').length;
        lineNumber += 4 + contentLines;
    }
    
    const content = formatSessionWithHighlight(session, highlightMessage);
    
    vscode.workspace.openTextDocument({
        content,
        language: 'markdown'
    }).then(doc => {
        vscode.window.showTextDocument(doc, { preview: true }).then(editor => {
            // Scroll to the highlighted message
            const position = new vscode.Position(Math.max(0, foundLine - 3), 0);
            editor.revealRange(
                new vscode.Range(position, position),
                vscode.TextEditorRevealType.AtTop
            );
        });
    });
}

/**
 * Format session with enhanced highlighting for the target message
 */
function formatSessionWithHighlight(session: ChatSession, highlightMessage: ChatMessage): string {
    let content = `# ${session.title || 'Chat Session'}\n\n`;
    content += `**Session ID:** ${session.id}\n`;
    content += `**Created:** ${new Date(session.timestamp).toLocaleString()}\n`;
    content += `**Messages:** ${session.messages.length}\n\n`;
    content += `---\n\n`;
    
    let messageNum = 1;
    for (const msg of session.messages) {
        const isHighlighted = msg.content === highlightMessage.content && msg.timestamp === highlightMessage.timestamp;
        const roleLabel = msg.role === 'user' ? '👤 **User**' : '🤖 **Assistant**';
        
        if (isHighlighted) {
            // Enhanced highlight block
            content += `## ↓↓↓ HIGHLIGHTED MESSAGE (${messageNum}) ↓↓↓\n\n`;
            content += `### ${roleLabel}\n`;
            content += `*${new Date(msg.timestamp).toLocaleTimeString()}*\n\n`;
            content += `${msg.content}\n\n`;
            content += `## ↑↑↑ END HIGHLIGHTED MESSAGE ↑↑↑\n\n`;
        } else {
            content += `### ${roleLabel} (${messageNum})\n`;
            content += `*${new Date(msg.timestamp).toLocaleTimeString()}*\n\n`;
            content += `${msg.content}\n\n`;
        }
        content += `---\n\n`;
        messageNum++;
    }
    
    return content;
}

export function deactivate() {
    console.log('AI Chat History deactivated');
}
