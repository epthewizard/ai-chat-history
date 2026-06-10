import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { execSync } from 'child_process';
import Fuse from 'fuse.js';

// Store extension path (no longer needed for WASM but kept for compatibility)
let extensionPath: string = '';

export function setExtensionPath(extPath: string) {
    extensionPath = extPath;
}

/**
 * Native SQLite reader using sqlite3 CLI to properly handle WAL mode.
 * This is necessary because sql.js reads the database file as a static buffer
 * and cannot see changes in the WAL (Write-Ahead Log) file.
 */
class NativeSqliteReader {
    private static _sqlite3Available: boolean | null = null;
    private static _warningShown = false;

    /**
     * Check if sqlite3 CLI is available on this system
     */
    static isSqlite3Available(): boolean {
        if (this._sqlite3Available !== null) {
            return this._sqlite3Available;
        }

        try {
            // Check if sqlite3 exists
            execSync(process.platform === 'win32' ? 'where sqlite3' : 'which sqlite3', {
                encoding: 'utf8',
                timeout: 5000,
                stdio: 'pipe'
            });
            this._sqlite3Available = true;
            console.log('[CopilotHistory] sqlite3 CLI found');
        } catch {
            this._sqlite3Available = false;
            console.log('[CopilotHistory] sqlite3 CLI not found on system');
            
            // Show warning for Windows users
            if (!this._warningShown && process.platform === 'win32') {
                this._warningShown = true;
                vscode.window.showWarningMessage(
                    'AI Chat History: sqlite3 not found. For best Copilot archive sync, install SQLite from https://sqlite.org/download.html and add to PATH.',
                    'Learn More'
                ).then(selection => {
                    if (selection === 'Learn More') {
                        vscode.env.openExternal(vscode.Uri.parse('https://sqlite.org/download.html'));
                    }
                });
            }
        }
        return this._sqlite3Available;
    }

    /**
     * Query a SQLite database using the native sqlite3 CLI.
     * Returns the JSON output of the query.
     */
    static query(dbPath: string, sql: string): string | null {
        if (!this.isSqlite3Available()) {
            return null;
        }

        try {
            // Use -json output mode for easier parsing
            // -readonly ensures we don't modify the database
            const result = execSync(
                `sqlite3 -readonly -json "${dbPath}" "${sql.replace(/"/g, '\\"')}"`,
                { 
                    encoding: 'utf8',
                    maxBuffer: 50 * 1024 * 1024, // 50MB buffer for large results
                    timeout: 10000 // 10 second timeout
                }
            );
            return result.trim();
        } catch (err: any) {
            // If -json is not supported (older sqlite3), fall back to line mode
            if (err.message?.includes('unknown option') || err.message?.includes('-json')) {
                return this.queryLegacy(dbPath, sql);
            }
            console.log('[CopilotHistory] NativeSqliteReader error:', err.message);
            return null;
        }
    }

    /**
     * Legacy query method for older sqlite3 versions without -json support
     */
    static queryLegacy(dbPath: string, sql: string): string | null {
        try {
            const result = execSync(
                `sqlite3 -readonly "${dbPath}" "${sql.replace(/"/g, '\\"')}"`,
                { 
                    encoding: 'utf8',
                    maxBuffer: 50 * 1024 * 1024,
                    timeout: 10000
                }
            );
            return result.trim();
        } catch (err: any) {
            console.log('[CopilotHistory] NativeSqliteReader legacy error:', err.message);
            return null;
        }
    }

    /**
     * Get a single value from ItemTable by key
     */
    static getItemValue(dbPath: string, key: string): string | null {
        const sql = `SELECT value FROM ItemTable WHERE key = '${key}'`;
        const result = this.query(dbPath, sql);
        
        if (!result) {
            return null;
        }

        try {
            // Try JSON format first
            const parsed = JSON.parse(result);
            if (Array.isArray(parsed) && parsed.length > 0 && parsed[0].value !== undefined) {
                return parsed[0].value;
            }
        } catch {
            // Not JSON, assume raw value (legacy mode)
            return result;
        }
        
        return null;
    }
}

export interface FileLink {
    path: string;
    lineNumber?: number;
    exists: boolean;
    action?: 'created' | 'modified' | 'deleted' | 'referenced';
}

export interface ChatMessage {
    sessionId: string;
    timestamp: number;
    role: 'user' | 'assistant';
    content: string;
    preview: string;
    source: ChatSource;
    fileLinks?: FileLink[];
}

export type ChatSource = 'all' | 'copilot' | 'codex' | 'claude';

export interface ChatSession {
    id: string;
    title: string;
    timestamp: number;
    messages: ChatMessage[];
    source: Exclude<ChatSource, 'all'>;
    workspace?: string;
    filePath?: string;
    isArchived: boolean;  // True if explicitly archived by user
    isDeleted: boolean;   // True if content was deleted (no .jsonl file)
}

export class ChatHistoryProvider {
    private sessions: ChatSession[] = [];
    private messages: ChatMessage[] = [];
    private fuse: Fuse<ChatMessage> | null = null;
    private activeSource: ChatSource = 'copilot';
    private sessionTitles: Map<string, { title: string; isEmpty: boolean; isArchived: boolean }> = new Map();
    private archivedSessionIds: Set<string> = new Set();  // Sessions archived via agentSessions.state.cache
    // Track ALL session IDs from agentSessions.state.cache with their archived status
    // Value: true = archived, false = explicitly unarchived, null = never touched
    private allCachedSessionIds: Map<string, boolean | null> = new Map();

    // ── Persistent caches (survive across refresh() calls) ──
    // Avoids re-running sqlite3 for unchanged state.vscdb files
    private dbRawCache: Map<string, { mtime: number; archivedValue: string | null; titleValue: string | null }> = new Map();
    // Avoids re-parsing JSONL files whose content hasn't changed
    private jsonlParseCache: Map<string, { mtime: number; sessionId: string; lastMsgTimestamp: number; messages: ChatMessage[] }> = new Map();

    constructor() {}

    async refresh(): Promise<void> {
        this.sessions = [];
        this.messages = [];
        this.sessionTitles.clear();
        this.archivedSessionIds.clear();
        this.allCachedSessionIds.clear();
        
        // Find VS Code storage locations
        const vscodePath = this.getVSCodeStoragePath();
        console.log('[CopilotHistory] Starting refresh, vscodePath:', vscodePath);
        
        // Load session titles from state.vscdb files (proper AI-generated titles)
        await this.loadSessionTitles(vscodePath);
        console.log('[CopilotHistory] After loadSessionTitles:', 
            'sessionTitles.size=', this.sessionTitles.size, 
            'archivedSessionIds.size=', this.archivedSessionIds.size);
        
        // Parse only from VS Code workspace storage (same as native Copilot)
        await this.parseWorkspaceStorage(vscodePath);
        await this.parseCodexSessions();
        await this.parseClaudeSessions();
        
        // Debug: show which sessions are archived
        const archivedSessions = this.sessions.filter(s => s.isArchived);
        console.log('[CopilotHistory] After parseWorkspaceStorage:', 
            'sessions.count=', this.sessions.length,
            'archivedCount=', archivedSessions.length);
        if (archivedSessions.length > 0) {
            console.log('[CopilotHistory] Archived sessions:', 
                archivedSessions.map(s => s.id.substring(0, 8)).join(', '));
        }
        console.log('[CopilotHistory] archivedSessionIds Set contains:', 
            Array.from(this.archivedSessionIds).map(id => id.substring(0, 8)).join(', '));
        
        // Build search index
        this.buildSearchIndex();
    }

    setActiveSource(source: ChatSource): void {
        this.activeSource = source;
        this.buildSearchIndex();
    }

    getActiveSource(): ChatSource {
        return this.activeSource;
    }

    getAvailableSources(): { id: ChatSource; label: string; sessions: number; messages: number }[] {
        const sources: ChatSource[] = ['all', 'copilot', 'codex', 'claude'];
        return sources.map(source => ({
            id: source,
            label: this.getSourceLabel(source),
            sessions: this.getSessionsForSource(source).length,
            messages: this.getMessagesForSource(source).length
        }));
    }

    getSourceLabel(source: ChatSource): string {
        switch (source) {
            case 'copilot': return 'Copilot';
            case 'codex': return 'Codex';
            case 'claude': return 'Claude';
            default: return 'All';
        }
    }
    
    private async loadSessionTitles(basePath: string): Promise<void> {
        const workspaceStoragePath = path.join(basePath, 'workspaceStorage');
        console.log('[CopilotHistory] loadSessionTitles checking:', workspaceStoragePath);
        
        if (!fs.existsSync(workspaceStoragePath)) {
            console.log('[CopilotHistory] workspaceStoragePath does not exist');
            return;
        }
        
        console.log('[CopilotHistory] Using native sqlite3 CLI for WAL support');
        
        // Global map to store archived status from ALL workspaces
        // Key: sessionId, Value: { archived: true/false/null, timestamp: number }
        // archived: true = explicitly archived, false = explicitly unarchived, null = never touched archive button
        // We track timestamps to handle edge cases where same session appears in multiple workspaces
        const globalArchivedStatus = new Map<string, { archived: boolean | null; timestamp: number }>();
        
        try {
            const workspaces = fs.readdirSync(workspaceStoragePath);
            console.log('[CopilotHistory] Found', workspaces.length, 'workspaces to scan');
            
            for (const workspace of workspaces) {
                const stateDbPath = path.join(workspaceStoragePath, workspace, 'state.vscdb');
                
                if (fs.existsSync(stateDbPath)) {
                    // Get file modification time to determine freshest state
                    // Also check WAL file modification time since VS Code uses WAL mode
                    const walPath = stateDbPath + '-wal';
                    let dbMtime = fs.statSync(stateDbPath).mtimeMs;
                    if (fs.existsSync(walPath)) {
                        const walMtime = fs.statSync(walPath).mtimeMs;
                        dbMtime = Math.max(dbMtime, walMtime);  // Use the more recent timestamp
                    }
                    
                    try {
                        // Check in-memory cache first — skip sqlite3 if DB hasn't changed
                        const cachedDb = this.dbRawCache.get(stateDbPath);
                        let archivedValue: string | null;
                        let titleValue: string | null;

                        if (cachedDb && cachedDb.mtime === dbMtime) {
                            archivedValue = cachedDb.archivedValue;
                            titleValue    = cachedDb.titleValue;
                        } else {
                            // DB changed (or first run) — read from sqlite3 and cache
                            archivedValue = NativeSqliteReader.getItemValue(stateDbPath, 'agentSessions.state.cache');
                            titleValue    = NativeSqliteReader.getItemValue(stateDbPath, 'chat.ChatSessionStore.index');
                            this.dbRawCache.set(stateDbPath, { mtime: dbMtime, archivedValue, titleValue });
                        }

                        // STEP 1: Read archived status from agentSessions.state.cache
                        
                        let archivedFoundInWorkspace = 0;
                        if (archivedValue) {
                            try {
                                const archivedData = JSON.parse(archivedValue);
                                if (Array.isArray(archivedData)) {
                                    for (const entry of archivedData) {
                                        // Process ALL entries regardless of archived value (true, false, null/undefined)
                                        if (entry.resource) {
                                            const base64Id = entry.resource.split('/').pop();
                                            if (base64Id) {
                                                try {
                                                    const sessionId = Buffer.from(base64Id, 'base64').toString('utf8');
                                                    
                                                    // Check if we already have this session from another workspace
                                                    const existing = globalArchivedStatus.get(sessionId);
                                                    
                                                    // Determine archived value: true, false, or null
                                                    const archivedStatus = entry.archived === true ? true : 
                                                                         entry.archived === false ? false : null;
                                                    
                                                    // Use the most recent state (newer dbMtime wins)
                                                    if (!existing || dbMtime > existing.timestamp) {
                                                        globalArchivedStatus.set(sessionId, {
                                                            archived: archivedStatus,
                                                            timestamp: dbMtime
                                                        });
                                                        archivedFoundInWorkspace++;
                                                    }
                                                } catch (decodeErr) {
                                                    // Skip if can't decode
                                                }
                                            }
                                        }
                                    }
                                }
                            } catch (parseErr) {
                                // Skip if can't parse
                            }
                        }
                        
                        // STEP 2: Read titles/isEmpty from chat.ChatSessionStore.index
                        
                        let titlesFoundInWorkspace = 0;
                        if (titleValue) {
                            try {
                                const data = JSON.parse(titleValue);
                                if (data.entries) {
                                    for (const [key, entry] of Object.entries(data.entries) as [string, any][]) {
                                        if (entry.sessionId && entry.title) {
                                            // Don't set isArchived here - do it after collecting all archived status
                                            // This ensures we use the most recent archived status from globalArchivedStatus
                                            this.sessionTitles.set(entry.sessionId, {
                                                title: entry.title,
                                                isEmpty: entry.isEmpty === true,
                                                isArchived: false  // Will be updated later
                                            });
                                            titlesFoundInWorkspace++;
                                        }
                                    }
                                }
                            } catch (parseErr) {
                                // Skip if can't parse
                            }
                        }
                        
                        if (titlesFoundInWorkspace > 0 || archivedFoundInWorkspace > 0) {
                            console.log('[CopilotHistory] Workspace', workspace.substring(0, 8) + '...:', 
                                'titles=', titlesFoundInWorkspace, 
                                'archivedInWs=', archivedFoundInWorkspace);
                        }
                    } catch (dbErr) {
                        console.log(`[CopilotHistory] Could not read state.vscdb for ${workspace}:`, dbErr);
                    }
                }
            }
            
            // STEP 3: Apply archived status from global map to all relevant data structures
            for (const [sessionId, status] of globalArchivedStatus) {
                // Track ALL sessions in allCachedSessionIds (for detecting deleted sessions later)
                this.allCachedSessionIds.set(sessionId, status.archived);
                
                if (status.archived === true) {
                    this.archivedSessionIds.add(sessionId);
                } else {
                    // NOT archived (false or null) - ensure removed from archived set
                    this.archivedSessionIds.delete(sessionId);
                }
                
                // Update sessionTitles if entry exists
                const titleInfo = this.sessionTitles.get(sessionId);
                if (titleInfo) {
                    titleInfo.isArchived = status.archived === true;
                }
            }
            
            console.log('[CopilotHistory] Final counts from agentSessions.state.cache:',
                '\n  - Total cached sessions:', this.allCachedSessionIds.size,
                '\n  - Archived (true):', Array.from(this.allCachedSessionIds.values()).filter(v => v === true).length,
                '\n  - Not archived (false):', Array.from(this.allCachedSessionIds.values()).filter(v => v === false).length,
                '\n  - Never touched (null):', Array.from(this.allCachedSessionIds.values()).filter(v => v === null).length);
            
        } catch (err) {
            console.error('[CopilotHistory] Error loading session titles:', err);
        }
    }

    private getVSCodeStoragePath(): string {
        // Check for custom path in settings
        const config = vscode.workspace.getConfiguration('copilotChatHistory');
        const customPath = config.get<string>('storagePath', '');
        
        if (customPath && customPath.trim() !== '') {
            // Expand ~ to home directory
            const expandedPath = customPath.startsWith('~') 
                ? path.join(os.homedir(), customPath.slice(1)) 
                : customPath;
            console.log('[CopilotHistory] Using custom storage path:', expandedPath);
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

    private async parseWorkspaceStorage(basePath: string): Promise<void> {
        const workspaceStoragePath = path.join(basePath, 'workspaceStorage');
        
        if (!fs.existsSync(workspaceStoragePath)) {
            console.log('Workspace storage not found');
            return;
        }

        try {
            const workspaces = fs.readdirSync(workspaceStoragePath);
            
            for (const workspace of workspaces) {
                // CORRECT PATH: chatSessions folder at workspace level (not inside GitHub.copilot-chat)
                const chatSessionsPath = path.join(workspaceStoragePath, workspace, 'chatSessions');
                
                if (fs.existsSync(chatSessionsPath)) {
                    await this.parseChatSessionsFolder(chatSessionsPath, workspace);
                }
            }
            
            // Find ALL sessions from agentSessions.state.cache that don't have .jsonl content files
            // These are "deleted" sessions - regardless of archived status
            const loadedSessionIds = new Set(this.sessions.map(s => s.id));
            const missingSessionIds: { id: string; archived: boolean | null }[] = [];
            
            for (const [sessionId, archivedStatus] of this.allCachedSessionIds) {
                if (!loadedSessionIds.has(sessionId)) {
                    missingSessionIds.push({ id: sessionId, archived: archivedStatus });
                }
            }
            
            console.log('[CopilotHistory] Missing sessions (no .jsonl file):', missingSessionIds.length,
                '\n  - Archived=true:', missingSessionIds.filter(s => s.archived === true).length,
                '\n  - Archived=false:', missingSessionIds.filter(s => s.archived === false).length,
                '\n  - Archived=null:', missingSessionIds.filter(s => s.archived === null).length);
            
            // REMOVED: Don't create placeholder sessions for deleted sessions
            // User requested: "if all deleted sessions don't have messages, don't need sessions as it is empty"
            // Sessions without .jsonl files have no messages, so we skip them entirely
            
            const deletedCount = this.sessions.filter(s => s.isDeleted).length;
            const archivedCount = this.sessions.filter(s => s.isArchived && !s.isDeleted).length;
            const activeCount = this.sessions.filter(s => !s.isArchived && !s.isDeleted).length;
            
            console.log('[CopilotHistory] Session summary:',
                '\n  - Total sessions:', this.sessions.length,
                '\n  - Active sessions:', activeCount,
                '\n  - Archived sessions:', archivedCount,
                '\n  - Deleted sessions (no content):', deletedCount
            );
            
        } catch (error) {
            console.error('Error parsing workspace storage:', error);
        }
    }

    private async parseChatSessionsFolder(folderPath: string, workspaceId: string): Promise<void> {
        try {
            const files = fs.readdirSync(folderPath);
            
            for (const file of files) {
                if (file.endsWith('.jsonl')) {
                    const filePath = path.join(folderPath, file);
                    await this.parseCopilotChatJsonl(filePath, workspaceId);
                }
            }
        } catch (error) {
            console.error(`Error parsing chat sessions folder ${folderPath}:`, error);
        }
    }
    
    private async parseCopilotChatJsonl(filePath: string, workspaceId: string): Promise<void> {
        try {
            // ── Incremental cache: skip re-parsing if the file hasn't changed ──
            const fileMtime = fs.statSync(filePath).mtimeMs;
            const cachedJsonl = this.jsonlParseCache.get(filePath);
            if (cachedJsonl && cachedJsonl.mtime === fileMtime) {
                const { sessionId, lastMsgTimestamp, messages } = cachedJsonl;
                const storedInfo = this.sessionTitles.get(sessionId);
                if (storedInfo?.isEmpty === true) { return; }  // Still skip empty sessions
                const sessionTitle = storedInfo?.title || `Session ${sessionId.substring(0, 8)}`;
                const inArchivedSet = this.archivedSessionIds.has(sessionId);
                const finalIsArchived = (storedInfo?.isArchived === true) || inArchivedSet;
                const session: ChatSession = {
                    id: sessionId, title: sessionTitle, timestamp: lastMsgTimestamp,
                    messages, source: 'copilot', workspace: workspaceId, filePath, isArchived: finalIsArchived, isDeleted: false
                };
                this.sessions.push(session);
                this.messages.push(...messages);
                return;
            }

            const content = fs.readFileSync(filePath, 'utf8');
            const lines = content.split('\n').filter(l => l.trim());
            
            if (lines.length === 0) return;
            
            // CRITICAL FIX: JSONL uses DELTA format!
            // - Line 0 (kind=0): Initial session state - may have empty requests[]
            // - Line N (kind=1): NEW requests added as delta updates in v[]
            // - Line N (kind=2): State updates (tools, selections) - skip
            // Must aggregate requests from ALL lines, not just Line 0!
            
            const firstLine = JSON.parse(lines[0]);
            const sessionData = firstLine.v || firstLine;
            
            // Handle non-dict data (some files have arrays or strings)
            if (typeof sessionData !== 'object' || Array.isArray(sessionData)) {
                return; // Skip invalid data
            }
            
            const sessionId = sessionData.sessionId || path.basename(filePath, '.jsonl');
            
            // Collect ALL requests FIRST to determine title and timestamp
            // JSONL format: kind=0 is initial state, kind=1 is UI/property deltas, kind=2 contains request objects
            const allRequests: any[] = [];
            // Map of request index → final response items from last delta line
            // k=['requests', N, 'response'] lines contain the response parts for requests[N]
            const responseDeltas = new Map<number, any[]>();
            
            // Step 1: Get initial requests from Line 0 (kind=0)
            if (sessionData.requests && Array.isArray(sessionData.requests)) {
                allRequests.push(...sessionData.requests);
            }
            
            // Step 2: Parse ALL lines for kind=2 delta updates
            // - k=['requests']: new request objects being added
            // - k=['requests', N, 'response']: response items for requests[N] (last line wins = final state)
            for (let i = 1; i < lines.length; i++) {
                try {
                    const lineData = JSON.parse(lines[i]);
                    if (lineData.kind === 2 && Array.isArray(lineData.v)) {
                        const k = lineData.k;
                        if (Array.isArray(k)) {
                            if (k.length === 1 && k[0] === 'requests') {
                                // New request being appended to requests array
                                for (const item of lineData.v) {
                                    if (item && typeof item === 'object' && item.message) {
                                        allRequests.push(item);
                                    }
                                }
                            } else if (k.length === 3 && k[0] === 'requests' && typeof k[1] === 'number' && k[2] === 'response') {
                                // Response delta: last line for this index is the final state
                                responseDeltas.set(k[1], lineData.v);
                            }
                        } else {
                            // Fallback: no k field - look for items with message (older format)
                            for (const item of lineData.v) {
                                if (item && typeof item === 'object' && item.message) {
                                    allRequests.push(item);
                                }
                            }
                        }
                    }
                } catch (lineErr) {
                    // Skip malformed lines
                    continue;
                }
            }
            
            // Step 2b: Deduplicate allRequests — the kind=0 initial state and kind=2 delta lines
            // can both contain the same request objects, leading to duplicate messages.
            const seenReqIds = new Set<string>();
            const dedupedRequests: any[] = [];
            for (const req of allRequests) {
                const reqId = req.requestId || req.message?.requestId;
                if (reqId) {
                    if (!seenReqIds.has(reqId)) {
                        seenReqIds.add(reqId);
                        dedupedRequests.push(req);
                    }
                } else {
                    // No requestId — use message text + timestamp as a key
                    const fallbackKey = (req.message?.text || '').substring(0, 80) + ':' + (req.timestamp || 0);
                    if (!seenReqIds.has(fallbackKey)) {
                        seenReqIds.add(fallbackKey);
                        dedupedRequests.push(req);
                    }
                }
            }
            allRequests.splice(0, allRequests.length, ...dedupedRequests);

            // Step 3: Get stored info from state.vscdb (title, isEmpty, isArchived)
            const storedInfo = this.sessionTitles.get(sessionId);
            
            // Debug: Log first 3 sessions' title lookup status
            if (this.sessions.length < 3) {
                console.log('[CopilotHistory] Session', sessionId.substring(0, 8), 
                    'storedInfo:', storedInfo ? `title="${storedInfo.title.substring(0, 30)}", archived=${storedInfo.isArchived}` : 'NOT FOUND');
            }
            
            // Determine title - PRIORITY: state.vscdb -> customTitle -> first message
            let sessionTitle = storedInfo?.title || sessionData.customTitle || '';
            if (!sessionTitle && allRequests.length > 0) {
                const firstMsg = allRequests[0]?.message?.text;
                if (firstMsg) {
                    // Truncate to ~50 chars like VS Code does
                    sessionTitle = firstMsg.length > 50 ? firstMsg.substring(0, 47) + '...' : firstMsg;
                }
            }
            if (!sessionTitle) {
                sessionTitle = `Session ${sessionId.substring(0, 8)}`;
            }
            
            // Check if session is marked as empty/deleted in state.vscdb
            const isEmptySession = storedInfo?.isEmpty === true;
            
            // Step 4: Use LAST message timestamp for grouping (not creationDate)
            // This matches VS Code's behavior - sessions appear in "Today" if they have recent activity
            let lastMsgTimestamp = sessionData.creationDate || Date.now();
            for (const req of allRequests) {
                if (req.timestamp && req.timestamp > lastMsgTimestamp) {
                    lastMsgTimestamp = req.timestamp;
                }
            }
            
            // Check archived status
            const inArchivedSet = this.archivedSessionIds.has(sessionId);
            const fromStoredInfo = storedInfo?.isArchived === true;
            const finalIsArchived = fromStoredInfo || inArchivedSet;
            
            // Debug: log every session's archived status
            if (inArchivedSet || fromStoredInfo) {
                console.log('[CopilotHistory] Session', sessionId.substring(0, 8), 
                    'ARCHIVED:', finalIsArchived, 
                    '(fromStoredInfo=', fromStoredInfo, 
                    'inArchivedSet=', inArchivedSet, ')');
            }
            
            const session: ChatSession = {
                id: sessionId,
                title: sessionTitle,
                timestamp: lastMsgTimestamp,  // Use last message time for grouping
                messages: [],
                source: 'copilot',
                workspace: workspaceId,
                filePath: filePath,
                isArchived: finalIsArchived,
                isDeleted: false  // Has content file, not deleted
            };
            
            // Process all collected requests
            for (let reqIdx = 0; reqIdx < allRequests.length; reqIdx++) {
                const request = allRequests[reqIdx];
                    const msgTimestamp = request.timestamp || session.timestamp;
                    
                    // ===== EXTRACT USER MESSAGE =====
                    let userText = '';
                    
                    // Priority 1: message.text (most reliable)
                    if (request.message?.text) {
                        userText = request.message.text;
                    }
                    // Priority 2: renderedUserMessage array
                    else if (request.renderedUserMessage) {
                        userText = this.extractTextFromRendered(request.renderedUserMessage);
                    }
                    // Priority 3: result metadata
                    else if (request.result?.metadata?.renderedUserMessage) {
                        userText = this.extractTextFromRendered(request.result.metadata.renderedUserMessage);
                    }
                    
                    if (userText) {
                        session.messages.push({
                            sessionId,
                            timestamp: msgTimestamp,
                            role: 'user',
                            content: userText,
                            preview: userText.substring(0, 200),
                            source: 'copilot'
                        });
                    }
                    
                    // ===== EXTRACT ASSISTANT RESPONSE =====
                    // Use last response delta for this request index (final complete state).
                    // Falls back to request.response for older JSONL formats.
                    const responseParts: string[] = [];
                    const responseItems: any[] = responseDeltas.get(reqIdx) 
                        ?? (Array.isArray(request.response) ? request.response : []);
                    
                    if (responseItems.length > 0) {
                        for (const respPart of responseItems) {
                            if (!respPart || typeof respPart !== 'object') continue;
                            
                            const kind = 'kind' in respPart ? respPart.kind : null;
                            
                            if (kind === null) {
                                // NO_KIND items: text chunks from the AI
                                // These have keys: value, supportThemeIcons, supportHtml, baseUri, ...
                                if (typeof respPart.value === 'string' && respPart.value.trim()) {
                                    responseParts.push(respPart.value);
                                } else if (respPart.value?.content) {
                                    responseParts.push(respPart.value.content);
                                }
                            } else if (kind === 'inlineReference') {
                                // Inline file/symbol reference between text fragments
                                const ref = respPart.inlineReference;
                                const name = typeof ref === 'string' ? ref
                                    : typeof ref?.name === 'string' ? ref.name : '';
                                const uriPath = ref?.uri?.path || ref?.uri?.fsPath || '';
                                if (uriPath) {
                                    const display = name || path.basename(uriPath);
                                    responseParts.push(`[${display}](file://${uriPath})`);
                                } else if (name) {
                                    responseParts.push('`' + name + '`');
                                }
                            } else if (kind === 'text' && typeof respPart.value === 'string') {
                                responseParts.push(respPart.value);
                            } else if (kind === 'toolInvocationSerialized') {
                                // Prefer pastTenseMessage (completed action label) over invocationMessage (in-progress)
                                const past = respPart.pastTenseMessage;
                                const inv = respPart.invocationMessage;
                                const pastText = typeof past === 'string' ? past
                                    : typeof past?.value === 'string' ? past.value : null;
                                const invText = typeof inv === 'string' ? inv
                                    : typeof inv?.value === 'string' ? inv.value : null;
                                const toolText = pastText || invText;
                                if (toolText && toolText.trim()) {
                                    responseParts.push('\x00TOOL\x00' + toolText.trim());
                                }
                            }
                            // thinking / mcpServersStarting / progressTaskSerialized: skip
                        }
                    } else if (typeof request.response === 'string') {
                        responseParts.push(request.response);
                    } else if (request.response?.value?.content) {
                        responseParts.push(request.response.value.content);
                    } else if (request.response?.text) {
                        responseParts.push(request.response.text);
                    }
                    
                    const responseText = responseParts.join('');
                    

                    if (responseText) {
                        const fileLinks = this.extractFileLinks(responseText);
                        // Strip TOOL markers from preview so search snippets look clean
                        const cleanPreview = responseText.replace(/\x00TOOL\x00[^\x00]*/g, '').trim().substring(0, 200);
                        session.messages.push({
                            sessionId,
                            timestamp: msgTimestamp,
                            role: 'assistant',
                            content: responseText,
                            preview: cleanPreview,
                            source: 'copilot',
                            fileLinks: fileLinks.length > 0 ? fileLinks : undefined
                        });
                    }
                }
            
            // Skip sessions marked as empty/deleted in state.vscdb
            if (isEmptySession) {
                console.log(`Skipping empty/deleted session: ${sessionId}`);
                return;
            }
            
            // Add all messages to global list
            this.messages.push(...session.messages);
            
            // Store in cache so the next refresh() skips re-parsing this file if unchanged
            this.jsonlParseCache.set(filePath, {
                mtime: fileMtime,
                sessionId: session.id,
                lastMsgTimestamp: session.timestamp,
                messages: session.messages
            });
            
            // Add session
            this.sessions.push(session);
        } catch (error) {
            console.error(`Error parsing JSONL file ${filePath}:`, error);
        }
    }
    
    private extractTextFromRendered(rendered: any[]): string {
        if (!Array.isArray(rendered)) return '';
        
        let text = '';
        for (const part of rendered) {
            if (part.type === 1 && part.text) {
                // Extract user request from the text
                const match = part.text.match(/<userRequest>\s*([\s\S]*?)\s*<\/userRequest>/);
                if (match) {
                    text = match[1].trim();
                    // Clean up - remove (See <attachments>...) notes
                    text = text.replace(/\s*\(See <attachments>.*?\)/g, '').trim();
                } else if (!text) {
                    text = part.text;
                }
            }
        }
        return text;
    }

    private extractFileLinks(content: string): FileLink[] {
        const fileLinks: FileLink[] = [];
        const seen = new Map<string, FileLink>();
        
        // Helper to add or update file link
        const addFileLink = (filePath: string, action: 'created' | 'modified' | 'deleted' | 'referenced', lineNumber?: number) => {
            // Clean path of trailing punctuation
            filePath = filePath.replace(/[,;:!?)'"]+$/, '').trim();
            if (!filePath) return;
            
            const existing = seen.get(filePath);
            if (existing) {
                // Upgrade action priority: created/modified > deleted > referenced
                if (action === 'created' || action === 'modified') {
                    existing.action = action;
                }
                if (lineNumber && !existing.lineNumber) {
                    existing.lineNumber = lineNumber;
                }
            } else {
                const link: FileLink = {
                    path: filePath,
                    lineNumber,
                    exists: this.checkFileExists(filePath),
                    action
                };
                seen.set(filePath, link);
                fileLinks.push(link);
            }
        };
        
        // Pattern 1: Detect file creation patterns
        // "Created file:", "I've created", "saved to", "wrote to", "generated"
        const createdPatterns = [
            /(?:created|saved|wrote|generated)\s+(?:the\s+)?(?:file:?\s+)?`?([^\s`<>,;]+\.[a-zA-Z]{1,10})`?/gi,
            /(?:I've|I have|I'll|I will)?\s*creat(?:ed?|ing)\s+(?:the\s+)?(?:file\s+)?`?([^\s`<>,;]+\.[a-zA-Z]{1,10})`?/gi,
            /(?:new\s+file:?\s*)`?([^\s`<>,;]+\.[a-zA-Z]{1,10})`?/gi,
            /File\s+`?([^\s`<>,;]+\.[a-zA-Z]{1,10})`?\s+(?:has been\s+)?created/gi
        ];
        for (const regex of createdPatterns) {
            let match;
            while ((match = regex.exec(content)) !== null) {
                addFileLink(match[1], 'created');
            }
        }
        
        // Pattern 2: Detect file modification patterns
        // "Updated", "Modified", "Changed", "Edited"
        const modifiedPatterns = [
            /(?:updated|modified|changed|edited)\s+(?:the\s+)?(?:file:?\s+)?`?([^\s`<>,;]+\.[a-zA-Z]{1,10})`?/gi,
            /(?:I've|I have)?\s*(?:updated|modified|changed|edited)\s+`?([^\s`<>,;]+\.[a-zA-Z]{1,10})`?/gi,
            /File\s+`?([^\s`<>,;]+\.[a-zA-Z]{1,10})`?\s+(?:has been\s+)?(?:updated|modified)/gi,
            /(?:made\s+changes?\s+to|applied\s+to)\s+`?([^\s`<>,;]+\.[a-zA-Z]{1,10})`?/gi
        ];
        for (const regex of modifiedPatterns) {
            let match;
            while ((match = regex.exec(content)) !== null) {
                addFileLink(match[1], 'modified');
            }
        }
        
        // Pattern 3: Detect file deletion patterns  
        const deletedPatterns = [
            /(?:deleted|removed)\s+(?:the\s+)?(?:file:?\s+)?`?([^\s`<>,;]+\.[a-zA-Z]{1,10})`?/gi,
            /File\s+`?([^\s`<>,;]+\.[a-zA-Z]{1,10})`?\s+(?:has been\s+)?(?:deleted|removed)/gi
        ];
        for (const regex of deletedPatterns) {
            let match;
            while ((match = regex.exec(content)) !== null) {
                addFileLink(match[1], 'deleted');
            }
        }
        
        // Pattern 4: Copilot-style file references with actions
        // Format: "Creating [](file:///path)", "Created [](file:///path)", "Reading [](file:///path)"
        const copilotFilePatterns = [
            { pattern: /Creating\s+\[\]\(file:\/\/\/([^)]+)\)/gi, action: 'created' as const },
            { pattern: /Created\s+\[\]\(file:\/\/\/([^)]+)\)/gi, action: 'created' as const },
            { pattern: /Editing\s+\[\]\(file:\/\/\/([^)]+)\)/gi, action: 'modified' as const },
            { pattern: /Edited\s+\[\]\(file:\/\/\/([^)]+)\)/gi, action: 'modified' as const },
            { pattern: /Writing\s+(?:to\s+)?\[\]\(file:\/\/\/([^)]+)\)/gi, action: 'modified' as const },
            { pattern: /Wrote\s+(?:to\s+)?\[\]\(file:\/\/\/([^)]+)\)/gi, action: 'modified' as const },
            { pattern: /Updating\s+\[\]\(file:\/\/\/([^)]+)\)/gi, action: 'modified' as const },
            { pattern: /Updated\s+\[\]\(file:\/\/\/([^)]+)\)/gi, action: 'modified' as const },
            { pattern: /Deleting\s+\[\]\(file:\/\/\/([^)]+)\)/gi, action: 'deleted' as const },
            { pattern: /Deleted\s+\[\]\(file:\/\/\/([^)]+)\)/gi, action: 'deleted' as const },
            { pattern: /Reading\s+\[\]\(file:\/\/\/([^)]+)\)/gi, action: 'referenced' as const },
            { pattern: /Read\s+\[\]\(file:\/\/\/([^)]+)\)/gi, action: 'referenced' as const },
        ];
        for (const { pattern, action } of copilotFilePatterns) {
            let match;
            while ((match = pattern.exec(content)) !== null) {
                let filePath = match[1];
                let lineNumber: number | undefined;
                
                // Extract line number if present (#L10 or #1-1)
                const lineMatch = filePath.match(/^(.+?)#(?:L)?(\d+)/);
                if (lineMatch) {
                    filePath = lineMatch[1];
                    lineNumber = parseInt(lineMatch[2]);
                }
                // URL decode path
                filePath = decodeURIComponent(filePath);
                addFileLink(filePath, action, lineNumber);
            }
        }
        
        // Pattern 5: Markdown links [text](path/to/file.ext) or [text](path/to/file.ext#L10)
        // Note: [^\]]* allows empty brackets like []
        const mdLinkRegex = /\[([^\]]*)\]\(([^)]+)\)/g;
        let match;
        while ((match = mdLinkRegex.exec(content)) !== null) {
            const linkPath = match[2];
            // Skip URLs and already handled file:// URLs
            if (linkPath.startsWith('http://') || linkPath.startsWith('https://') || linkPath.startsWith('file://')) continue;
            
            let filePath = linkPath;
            let lineNumber: number | undefined;
            
            // Extract line number if present (#L10 or #L10-L20)
            const lineMatch = linkPath.match(/^(.+?)#L(\d+)/);
            if (lineMatch) {
                filePath = lineMatch[1];
                lineNumber = parseInt(lineMatch[2]);
            }
            
            addFileLink(filePath, 'referenced', lineNumber);
        }
        
        // Pattern 6: Backtick paths `path/to/file.ext`
        const backtickRegex = /`([^`]+\.[a-zA-Z]{1,10})`/g;
        while ((match = backtickRegex.exec(content)) !== null) {
            const filePath = match[1];
            // Must have a file extension and path separator, skip if looks like code
            if ((filePath.includes('/') || filePath.includes('\\')) && !filePath.includes('(') && !filePath.includes(' ')) {
                addFileLink(filePath, 'referenced');
            }
        }
        
        // Pattern 7: Standalone file:// URIs in content
        const fileUriRegex = /file:\/\/\/([^\s"<>,;)]+)/g;
        while ((match = fileUriRegex.exec(content)) !== null) {
            let filePath = match[1];
            let lineNumber: number | undefined;
            
            // Extract line number if present
            const lineMatch = filePath.match(/^(.+?)#(?:L)?(\d+)/);
            if (lineMatch) {
                filePath = lineMatch[1];
                lineNumber = parseInt(lineMatch[2]);
            }
            // URL decode path
            filePath = decodeURIComponent(filePath);
            addFileLink(filePath, 'referenced', lineNumber);
        }
        
        return fileLinks;
    }
    
    private checkFileExists(filePath: string): boolean {
        try {
            // Try absolute path first
            if (fs.existsSync(filePath)) return true;
            
            // Try relative to workspace folders
            const workspaceFolders = vscode.workspace.workspaceFolders;
            if (workspaceFolders) {
                for (const folder of workspaceFolders) {
                    const fullPath = path.join(folder.uri.fsPath, filePath);
                    if (fs.existsSync(fullPath)) return true;
                }
            }
            
            return false;
        } catch {
            return false;
        }
    }

    private async parseChatSessionResources(resourcesPath: string, workspaceId: string): Promise<void> {
        try {
            const dirs = fs.readdirSync(resourcesPath);
            
            for (const dir of dirs) {
                const sessionPath = path.join(resourcesPath, dir);
                const stat = fs.statSync(sessionPath);
                
                if (stat.isDirectory()) {
                    const files = fs.readdirSync(sessionPath);
                    
                    for (const file of files) {
                        if (file.endsWith('.json')) {
                            const filePath = path.join(sessionPath, file);
                            await this.parseSessionJson(filePath, dir, workspaceId);
                        }
                    }
                }
            }
        } catch (error) {
            console.error('Error parsing chat session resources:', error);
        }
    }

    private async parseSessionJson(filePath: string, sessionId: string, workspaceId: string): Promise<void> {
        try {
            const content = fs.readFileSync(filePath, 'utf8');
            const data = JSON.parse(content);
            
            if (data.messages && Array.isArray(data.messages)) {
                const sessionTimestamp = data.timestamp || Date.now();
                const storedInfo = this.sessionTitles.get(sessionId);
                
                // Check archived status from both sources (consistent with parseCopilotChatJsonl)
                const inArchivedSet = this.archivedSessionIds.has(sessionId);
                const fromStoredInfo = storedInfo?.isArchived === true;
                const finalIsArchived = fromStoredInfo || inArchivedSet;
                
                const session: ChatSession = {
                    id: sessionId,
                    title: storedInfo?.title || data.title || `Session ${sessionId.substring(0, 8)}`,
                    timestamp: sessionTimestamp,
                    messages: [],
                    source: 'copilot',
                    workspace: workspaceId,
                    isArchived: finalIsArchived,
                    isDeleted: false
                };

                for (const msg of data.messages) {
                    const chatMsg: ChatMessage = {
                        sessionId: sessionId,
                        timestamp: msg.timestamp || session.timestamp,
                        role: msg.role || 'user',
                        content: msg.content || msg.text || '',
                        preview: (msg.content || msg.text || '').substring(0, 200),
                        source: 'copilot'
                    };
                    
                    if (chatMsg.content) {
                        session.messages.push(chatMsg);
                        this.messages.push(chatMsg);
                    }
                }

                if (session.messages.length > 0) {
                    this.sessions.push(session);
                }
            }
        } catch (error) {
            // Silently skip invalid JSON files
        }
    }

    private async parseCodexSessions(): Promise<void> {
        const sessionsRoot = path.join(os.homedir(), '.codex', 'sessions');
        if (!fs.existsSync(sessionsRoot)) {
            console.log('[CopilotHistory] Codex sessions folder not found:', sessionsRoot);
            return;
        }

        const sessionIndex = this.loadCodexSessionIndex();
        for (const filePath of this.walkFiles(sessionsRoot, file => file.startsWith('rollout-') && file.endsWith('.jsonl'))) {
            this.parseCodexJsonl(filePath, sessionIndex);
        }
    }

    private parseCodexJsonl(filePath: string, sessionIndex: Map<string, string>): void {
        try {
            const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(l => l.trim());
            if (lines.length === 0) return;

            let rawSessionId = path.basename(filePath, '.jsonl').replace(/^rollout-[^-]+-[^-]+-[^-]+-[^-]+-[^-]+-/, '');
            let workspace = '';
            let timestamp = fs.statSync(filePath).mtimeMs;
            const messages: ChatMessage[] = [];

            for (const line of lines) {
                let record: any;
                try {
                    record = JSON.parse(line);
                } catch {
                    continue;
                }

                if (record.type === 'session_meta' && record.payload) {
                    if (record.payload.thread_source && record.payload.thread_source !== 'user') {
                        return;
                    }
                    if (record.payload.source?.subagent) {
                        return;
                    }
                    rawSessionId = record.payload.id || rawSessionId;
                    workspace = record.payload.cwd || workspace;
                    timestamp = this.parseTimestamp(record.payload.timestamp, timestamp);
                    continue;
                }

                if (record.type !== 'response_item' || record.payload?.type !== 'message') {
                    continue;
                }

                const role = record.payload.role;
                if (role !== 'user' && role !== 'assistant') {
                    continue;
                }

                const text = this.extractCodexContent(record.payload.content);
                if (!text.trim()) {
                    continue;
                }

                const msgTimestamp = this.parseTimestamp(record.timestamp, timestamp);
                timestamp = Math.max(timestamp, msgTimestamp);
                messages.push({
                    sessionId: `codex:${rawSessionId}`,
                    timestamp: msgTimestamp,
                    role,
                    content: text,
                    preview: text.substring(0, 200),
                    source: 'codex',
                    fileLinks: role === 'assistant' ? this.extractFileLinks(text) : undefined
                });
            }

            if (messages.length === 0) return;

            const session: ChatSession = {
                id: `codex:${rawSessionId}`,
                title: sessionIndex.get(rawSessionId) || this.buildSessionTitle(messages, `Codex ${rawSessionId.substring(0, 8)}`),
                timestamp,
                messages,
                source: 'codex',
                workspace,
                filePath,
                isArchived: false,
                isDeleted: false
            };
            this.sessions.push(session);
            this.messages.push(...messages);
        } catch (error) {
            console.error(`Error parsing Codex JSONL file ${filePath}:`, error);
        }
    }

    private loadCodexSessionIndex(): Map<string, string> {
        const titles = new Map<string, string>();
        const indexPath = path.join(os.homedir(), '.codex', 'session_index.jsonl');
        if (!fs.existsSync(indexPath)) {
            return titles;
        }

        try {
            const lines = fs.readFileSync(indexPath, 'utf8').split('\n').filter(l => l.trim());
            for (const line of lines) {
                try {
                    const entry = JSON.parse(line);
                    if (typeof entry.id === 'string' && typeof entry.thread_name === 'string' && entry.thread_name.trim()) {
                        titles.set(entry.id, entry.thread_name.trim());
                    }
                } catch {
                    continue;
                }
            }
        } catch (error) {
            console.error('[CopilotHistory] Error reading Codex session index:', error);
        }

        return titles;
    }

    private async parseClaudeSessions(): Promise<void> {
        const projectsRoot = path.join(os.homedir(), '.claude', 'projects');
        if (!fs.existsSync(projectsRoot)) {
            console.log('[CopilotHistory] Claude projects folder not found:', projectsRoot);
            return;
        }

        try {
            for (const projectDir of fs.readdirSync(projectsRoot)) {
                const projectPath = path.join(projectsRoot, projectDir);
                if (!fs.statSync(projectPath).isDirectory()) continue;

                for (const file of fs.readdirSync(projectPath)) {
                    if (!file.endsWith('.jsonl')) continue;
                    this.parseClaudeJsonl(path.join(projectPath, file), projectDir);
                }
            }
        } catch (error) {
            console.error('[CopilotHistory] Error scanning Claude projects:', error);
        }
    }

    private parseClaudeJsonl(filePath: string, encodedWorkspace: string): void {
        try {
            const lines = fs.readFileSync(filePath, 'utf8').split('\n').filter(l => l.trim());
            if (lines.length === 0) return;

            const rawSessionId = path.basename(filePath, '.jsonl');
            let workspace = this.decodeClaudeProjectPath(encodedWorkspace);
            let timestamp = fs.statSync(filePath).mtimeMs;
            const messages: ChatMessage[] = [];

            for (const line of lines) {
                let record: any;
                try {
                    record = JSON.parse(line);
                } catch {
                    continue;
                }

                const role = record.message?.role;
                if (role !== 'user' && role !== 'assistant') {
                    continue;
                }

                if (record.cwd) {
                    workspace = record.cwd;
                }

                const text = this.extractClaudeContent(record.message.content);
                if (!text.trim()) {
                    continue;
                }

                const msgTimestamp = this.parseTimestamp(record.timestamp, timestamp);
                timestamp = Math.max(timestamp, msgTimestamp);
                messages.push({
                    sessionId: `claude:${rawSessionId}`,
                    timestamp: msgTimestamp,
                    role,
                    content: text,
                    preview: text.substring(0, 200),
                    source: 'claude',
                    fileLinks: role === 'assistant' ? this.extractFileLinks(text) : undefined
                });
            }

            if (messages.length === 0) return;

            const session: ChatSession = {
                id: `claude:${rawSessionId}`,
                title: this.buildSessionTitle(messages, `Claude ${rawSessionId.substring(0, 8)}`),
                timestamp,
                messages,
                source: 'claude',
                workspace,
                filePath,
                isArchived: false,
                isDeleted: false
            };
            this.sessions.push(session);
            this.messages.push(...messages);
        } catch (error) {
            console.error(`Error parsing Claude JSONL file ${filePath}:`, error);
        }
    }

    private walkFiles(root: string, includeFile: (fileName: string) => boolean): string[] {
        const results: string[] = [];
        const stack = [root];

        while (stack.length > 0) {
            const current = stack.pop()!;
            let entries: string[];
            try {
                entries = fs.readdirSync(current);
            } catch {
                continue;
            }

            for (const entry of entries) {
                const fullPath = path.join(current, entry);
                let stat: fs.Stats;
                try {
                    stat = fs.statSync(fullPath);
                } catch {
                    continue;
                }

                if (stat.isDirectory()) {
                    stack.push(fullPath);
                } else if (stat.isFile() && includeFile(entry)) {
                    results.push(fullPath);
                }
            }
        }

        return results;
    }

    private extractCodexContent(content: any): string {
        if (typeof content === 'string') return this.cleanSystemNoise(content);
        if (!Array.isArray(content)) return '';

        const parts: string[] = [];
        for (const part of content) {
            if (typeof part === 'string') {
                parts.push(part);
            } else if (part?.type === 'input_text' || part?.type === 'output_text') {
                if (typeof part.text === 'string') parts.push(part.text);
            }
        }
        return this.cleanSystemNoise(parts.join('\n\n'));
    }

    private extractClaudeContent(content: any): string {
        if (typeof content === 'string') return this.cleanSystemNoise(content);
        if (!Array.isArray(content)) return '';

        const parts: string[] = [];
        for (const part of content) {
            if (typeof part === 'string') {
                parts.push(part);
            } else if (part?.type === 'text' && typeof part.text === 'string') {
                parts.push(part.text);
            }
        }
        return this.cleanSystemNoise(parts.join('\n\n'));
    }

    private cleanSystemNoise(text: string): string {
        return text
            .replace(/^# AGENTS\.md instructions for [\s\S]*?<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>/g, '')
            .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
            .replace(/<environment_context>[\s\S]*?<\/environment_context>/g, '')
            .trim();
    }

    private parseTimestamp(value: any, fallback: number): number {
        if (typeof value === 'number') {
            return value > 10_000_000_000 ? value : value * 1000;
        }
        if (typeof value === 'string') {
            const parsed = Date.parse(value);
            if (!Number.isNaN(parsed)) return parsed;
        }
        return fallback;
    }

    private buildSessionTitle(messages: ChatMessage[], fallback: string): string {
        const firstUser = messages.find(m => m.role === 'user' && m.content.trim());
        const text = (firstUser?.content || messages[0]?.content || fallback)
            .replace(/\s+/g, ' ')
            .trim();
        return text.length > 50 ? text.substring(0, 47) + '...' : text || fallback;
    }

    private decodeClaudeProjectPath(encodedWorkspace: string): string {
        if (!encodedWorkspace.startsWith('-')) {
            return encodedWorkspace;
        }
        return encodedWorkspace.replace(/-/g, path.sep);
    }

    private buildSearchIndex(): void {
        const config = vscode.workspace.getConfiguration('copilotChatHistory');
        const threshold = Math.min(config.get<number>('fuzzyThreshold', 0.4), 0.25);
        
        this.fuse = new Fuse(this.getMessagesForSource(this.activeSource), {
            keys: ['content', 'preview'],
            threshold: threshold,
            ignoreLocation: true,
            includeScore: true,
            includeMatches: true,
            minMatchCharLength: 2
        });
    }

    search(query: string): (ChatMessage & { matchSnippet?: string; matchRanges?: [number,number][] })[] {
        const normalizedQuery = query.trim();
        if (!this.fuse || !normalizedQuery) {
            return [];
        }

        const config = vscode.workspace.getConfiguration('copilotChatHistory');
        const maxResults = config.get<number>('maxResults', 100);
        const exactResults = this.searchExact(normalizedQuery, maxResults);

        if (exactResults.length > 0) {
            return exactResults;
        }
        
        const results = this.fuse.search(normalizedQuery, { limit: maxResults });
        return results.map(r => {
            // Find the first match in the 'content' field and extract a context snippet
            // so the result card shows text *around* the match, not just the first 200 chars.
            const contentMatch = r.matches?.find(m => m.key === 'content');
            let matchSnippet: string | undefined;
            let matchRanges: [number, number][] | undefined;

            if (contentMatch && contentMatch.indices && contentMatch.indices.length > 0) {
                const rawContent = r.item.content;
                // Pick the longest match span
                const best = [...contentMatch.indices].sort((a, b) => (b[1]-b[0]) - (a[1]-a[0]))[0];
                const midpoint = Math.floor((best[0] + best[1]) / 2);
                // Extract ~160 char window centred on the match
                const CTX = 80;
                const start = Math.max(0, midpoint - CTX);
                const end   = Math.min(rawContent.length, midpoint + CTX);
                const prefix = start > 0 ? '…' : '';
                const suffix = end < rawContent.length ? '…' : '';
                // Strip TOOL markers from snippet
                const raw = rawContent.substring(start, end).replace(/\x00TOOL\x00[^\x00]*/g, '').trim();
                matchSnippet = prefix + raw + suffix;
                // Adjust match ranges to be relative to the snippet start
                const offset = start - (prefix ? 1 : 0);
                matchRanges = contentMatch.indices
                    .filter(([s, e]) => s >= start && e <= end)
                    .map(([s, e]) => [s - start, e - start] as [number, number]);
            }

            return { ...r.item, matchSnippet, matchRanges };
        });
    }

    private searchExact(query: string, limit: number): (ChatMessage & { matchSnippet?: string; matchRanges?: [number,number][] })[] {
        const lowerQuery = query.toLowerCase();
        return this.getMessagesForSource(this.activeSource)
            .filter(message => message.content.toLowerCase().includes(lowerQuery) || message.preview.toLowerCase().includes(lowerQuery))
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, limit)
            .map(message => {
                const lowerContent = message.content.toLowerCase();
                const matchIndex = lowerContent.indexOf(lowerQuery);
                if (matchIndex === -1) {
                    return { ...message };
                }

                const CTX = 80;
                const start = Math.max(0, matchIndex - CTX);
                const end = Math.min(message.content.length, matchIndex + query.length + CTX);
                const prefix = start > 0 ? '…' : '';
                const suffix = end < message.content.length ? '…' : '';
                const raw = message.content.substring(start, end).replace(/\x00TOOL\x00[^\x00]*/g, '');
                const adjustedStart = (matchIndex - start) + prefix.length;

                return {
                    ...message,
                    matchSnippet: prefix + raw + suffix,
                    matchRanges: [[adjustedStart, adjustedStart + query.length - 1]]
                };
            });
    }

    searchSessionsByTitle(query: string): ChatSession[] {
        if (!query.trim()) {
            return [];
        }
        
        const lowerQuery = query.toLowerCase();
        return this.getSessionsForSource(this.activeSource).filter(s => 
            s.title.toLowerCase().includes(lowerQuery) && !s.isDeleted
        ).sort((a, b) => b.timestamp - a.timestamp);
    }

    getSessions(): ChatSession[] {
        return this.getSessionsForSource(this.activeSource).sort((a, b) => b.timestamp - a.timestamp);
    }

    getSessionCount(): number {
        return this.getSessionsForSource(this.activeSource).length;
    }

    getMessageCount(): number {
        return this.getMessagesForSource(this.activeSource).length;
    }

    getRecentMessages(limit: number = 20): ChatMessage[] {
        return this.getMessagesForSource(this.activeSource)
            .sort((a, b) => b.timestamp - a.timestamp)
            .slice(0, limit);
    }

    getSessionById(sessionId: string): ChatSession | undefined {
        return this.sessions.find(s => s.id === sessionId);
    }

    getSessionByMessage(message: ChatMessage): ChatSession | undefined {
        return this.sessions.find(s => s.id === message.sessionId);
    }

    private getSessionsForSource(source: ChatSource): ChatSession[] {
        const sessions = source === 'all'
            ? this.sessions
            : this.sessions.filter(s => s.source === source);
        return [...sessions];
    }

    private getMessagesForSource(source: ChatSource): ChatMessage[] {
        const messages = source === 'all'
            ? this.messages
            : this.messages.filter(m => m.source === source);
        return [...messages];
    }
}
