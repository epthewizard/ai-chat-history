import * as vscode from 'vscode';
import { ChatHistoryProvider, ChatSession, ChatMessage } from './chatHistoryProvider';

export class ChatTreeItem extends vscode.TreeItem {
    constructor(
        public readonly label: string,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly session?: ChatSession,
        public readonly message?: ChatMessage
    ) {
        super(label, collapsibleState);
        
        if (message) {
            this.description = this.formatTimestamp(message.timestamp);
            this.tooltip = message.content;
            this.contextValue = 'chatMessage';
            this.iconPath = message.role === 'user' 
                ? new vscode.ThemeIcon('account')
                : new vscode.ThemeIcon('copilot');
            this.command = {
                command: 'copilotChatHistory.openChat',
                title: 'Open Chat Message',
                arguments: [message]
            };
        } else if (session) {
            this.description = session.isDeleted 
                ? '(content deleted)' 
                : `${session.messages.length} messages`;
            this.tooltip = `${session.title}\n${this.formatTimestamp(session.timestamp)}`;
            this.contextValue = session.isDeleted ? 'deletedSession' : 'chatSession';
            this.iconPath = session.isDeleted 
                ? new vscode.ThemeIcon('trash')
                : new vscode.ThemeIcon('comment-discussion');
            
            // Add click command to open session in chat viewer panel (only if not deleted)
            if (!session.isDeleted && session.messages.length > 0) {
                this.command = {
                    command: 'copilotChatHistory.openSession',
                    title: 'Open Chat Session',
                    arguments: [session]
                };
            }
        }
    }

    private formatTimestamp(timestamp: number): string {
        const date = new Date(timestamp);
        const now = new Date();
        const isToday = date.toDateString() === now.toDateString();
        
        if (isToday) {
            return date.toLocaleTimeString('en-US', { 
                hour: '2-digit', 
                minute: '2-digit' 
            });
        }
        
        return date.toLocaleDateString('en-US', { 
            month: 'short', 
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
    }
}

export class HistoryTreeProvider implements vscode.TreeDataProvider<ChatTreeItem>, vscode.TreeDragAndDropController<ChatTreeItem> {
    readonly dragMimeTypes = ['text/plain'];
    readonly dropMimeTypes: string[] = [];

    private _onDidChangeTreeData: vscode.EventEmitter<ChatTreeItem | undefined | null | void> = 
        new vscode.EventEmitter<ChatTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<ChatTreeItem | undefined | null | void> = 
        this._onDidChangeTreeData.event;

    private searchResults: ChatMessage[] = [];
    private isShowingSearchResults: boolean = false;

    constructor(private chatHistoryProvider: ChatHistoryProvider) {}

    refresh(): void {
        this.isShowingSearchResults = false;
        this.searchResults = [];
        this._onDidChangeTreeData.fire();
    }

    showSearchResults(results: ChatMessage[]): void {
        this.searchResults = results;
        this.isShowingSearchResults = true;
        this._onDidChangeTreeData.fire();
    }

    clearSearch(): void {
        this.isShowingSearchResults = false;
        this.searchResults = [];
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: ChatTreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: ChatTreeItem): Thenable<ChatTreeItem[]> {
        if (this.isShowingSearchResults) {
            return this.getSearchResultsChildren(element);
        }
        return this.getSessionChildren(element);
    }

    private async getSearchResultsChildren(element?: ChatTreeItem): Promise<ChatTreeItem[]> {
        if (!element) {
            // Root level - show search results header and results
            const items: ChatTreeItem[] = [];
            
            // Header
            const header = new ChatTreeItem(
                `🔍 Search Results (${this.searchResults.length})`,
                vscode.TreeItemCollapsibleState.None
            );
            header.description = 'Click to clear search';
            header.command = {
                command: 'copilotChatHistory.clearSearch',
                title: 'Clear Search'
            };
            items.push(header);

            // Results
            for (const msg of this.searchResults) {
                const preview = msg.content.substring(0, 80) + (msg.content.length > 80 ? '...' : '');
                const item = new ChatTreeItem(
                    preview,
                    vscode.TreeItemCollapsibleState.None,
                    undefined,
                    msg
                );
                items.push(item);
            }

            return items;
        }

        return [];
    }

    private async getSessionChildren(element?: ChatTreeItem): Promise<ChatTreeItem[]> {
        if (!element) {
            // Root level - show sessions grouped by date
            const sessions = this.chatHistoryProvider.getSessions();
            const grouped = this.groupSessionsByDate(sessions);
            
            // Calculate counts for each category
            const activeCount = sessions.filter(s => !s.isArchived && !s.isDeleted && s.messages.length > 0).length;
            const archivedCount = sessions.filter(s => s.isArchived && !s.isDeleted).length;
            const deletedCount = sessions.filter(s => s.isDeleted).length;
            const totalCount = activeCount + archivedCount + deletedCount;
            const sourceLabel = this.chatHistoryProvider.getSourceLabel(this.chatHistoryProvider.getActiveSource());
            
            const items: ChatTreeItem[] = [];
            
            // Stats header with breakdown (only show deleted if > 0)
            const statsText = deletedCount > 0
                ? `📊 ${sourceLabel}: ${totalCount} sessions (${activeCount} active, ${archivedCount} archived, ${deletedCount} deleted)`
                : `📊 ${sourceLabel}: ${totalCount} sessions (${activeCount} active, ${archivedCount} archived)`;
            const statsHeader = new ChatTreeItem(
                statsText,
                vscode.TreeItemCollapsibleState.None
            );
            statsHeader.description = 'Click to switch source';
            statsHeader.command = {
                command: 'copilotChatHistory.selectSource',
                title: 'Select Chat Source'
            };
            items.push(statsHeader);

            // Date groups
            for (const [dateLabel, dateSessions] of grouped) {
                const groupItem = new ChatTreeItem(
                    dateLabel,
                    vscode.TreeItemCollapsibleState.Collapsed
                );
                groupItem.description = `${dateSessions.length} sessions`;
                
                // Set contextValue and icon based on group type
                if (dateLabel.startsWith('📦')) {
                    groupItem.contextValue = 'archivedGroup';
                    groupItem.iconPath = new vscode.ThemeIcon('archive');
                    (groupItem as any).isArchivedParent = true;
                } else if (dateLabel.startsWith('🗑️')) {
                    groupItem.contextValue = 'deletedGroup';
                    groupItem.iconPath = new vscode.ThemeIcon('trash');
                    (groupItem as any).isDeletedParent = true;
                } else {
                    groupItem.contextValue = 'dateGroup';
                    groupItem.iconPath = new vscode.ThemeIcon('calendar');
                }
                (groupItem as any).sessions = dateSessions;
                items.push(groupItem);
            }

            return items;
        }

        // Check if this is the Archived parent group - show date sub-groups
        if ((element as any).isArchivedParent && (element as any).sessions) {
            const archivedSessions = (element as any).sessions as ChatSession[];
            const dateGroups = this.groupArchivedByDate(archivedSessions);
            
            const items: ChatTreeItem[] = [];
            for (const [dateLabel, dateSessions] of dateGroups) {
                const groupItem = new ChatTreeItem(
                    dateLabel,
                    vscode.TreeItemCollapsibleState.Collapsed
                );
                groupItem.description = `${dateSessions.length} sessions`;
                groupItem.contextValue = 'archivedDateGroup';
                groupItem.iconPath = new vscode.ThemeIcon('calendar');
                (groupItem as any).sessions = dateSessions;
                items.push(groupItem);
            }
            return items;
        }

        // Check if this is the Deleted parent group - show all deleted sessions directly
        if ((element as any).isDeletedParent && (element as any).sessions) {
            const deletedSessions = (element as any).sessions as ChatSession[];
            return deletedSessions.map(session => {
                const item = new ChatTreeItem(
                    session.title,
                    vscode.TreeItemCollapsibleState.None,  // No children (no messages)
                    session
                );
                item.iconPath = new vscode.ThemeIcon('trash');
                item.description = '(content deleted)';
                item.contextValue = 'deletedSession';
                return item;
            });
        }

        // Check if this is a date group (including archived date sub-groups)
        if ((element as any).sessions) {
            const sessions = (element as any).sessions as ChatSession[];
            return sessions.map(session => new ChatTreeItem(
                session.title,
                vscode.TreeItemCollapsibleState.Collapsed,
                session
            ));
        }

        // Session level - show messages
        if (element.session) {
            return element.session.messages.map(msg => {
                const preview = msg.content.substring(0, 60) + (msg.content.length > 60 ? '...' : '');
                const roleIcon = msg.role === 'user' ? '👤' : '🤖';
                return new ChatTreeItem(
                    `${roleIcon} ${preview}`,
                    vscode.TreeItemCollapsibleState.None,
                    undefined,
                    msg
                );
            });
        }

        return [];
    }

    private groupSessionsByDate(sessions: ChatSession[]): Map<string, ChatSession[]> {
        // Separate deleted sessions (no content) and valid sessions
        const deletedSessions = sessions.filter(s => s.isDeleted);
        const validSessions = sessions.filter(s => s.messages.length > 0 && !s.isDeleted);
        
        // Hierarchical Grouping: Today → Yesterday → This Week → Last Week → Older weeks → Monthly
        const groups = new Map<string, ChatSession[]>();
        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
        
        // Calculate week boundaries (Sunday-based weeks)
        const dayOfWeek = now.getDay();
        const thisWeekStart = new Date(today.getTime() - dayOfWeek * 24 * 60 * 60 * 1000);
        const lastWeekStart = new Date(thisWeekStart.getTime() - 7 * 24 * 60 * 60 * 1000);
        const twoWeeksAgoStart = new Date(lastWeekStart.getTime() - 7 * 24 * 60 * 60 * 1000);
        
        // Month names for formatting
        const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
                           'July', 'August', 'September', 'October', 'November', 'December'];

        // Helper function to format date range
        const formatDateRange = (start: Date, end: Date): string => {
            const startMonth = monthNames[start.getMonth()].substring(0, 3);
            const endMonth = monthNames[end.getMonth()].substring(0, 3);
            if (start.getMonth() === end.getMonth()) {
                return `${startMonth} ${start.getDate()}-${end.getDate()}`;
            }
            return `${startMonth} ${start.getDate()} - ${endMonth} ${end.getDate()}`;
        };

        // Track monthly groups for ordering
        const monthlyGroups: Map<string, { year: number; month: number; sessions: ChatSession[] }> = new Map();

        for (const session of validSessions) {
            const sessionDate = new Date(session.timestamp);
            const sessionDay = new Date(sessionDate.getFullYear(), sessionDate.getMonth(), sessionDate.getDate());
            
            if (session.isArchived) {
                // Explicitly archived sessions
                if (!groups.has('📦 Archived')) {
                    groups.set('📦 Archived', []);
                }
                groups.get('📦 Archived')!.push(session);
            } else if (sessionDay.getTime() >= today.getTime()) {
                // Today
                if (!groups.has('📅 Today')) {
                    groups.set('📅 Today', []);
                }
                groups.get('📅 Today')!.push(session);
            } else if (sessionDay.getTime() >= yesterday.getTime()) {
                // Yesterday
                if (!groups.has('📅 Yesterday')) {
                    groups.set('📅 Yesterday', []);
                }
                groups.get('📅 Yesterday')!.push(session);
            } else if (sessionDay.getTime() >= thisWeekStart.getTime()) {
                // This Week (but not today/yesterday)
                const weekEnd = new Date(thisWeekStart.getTime() + 6 * 24 * 60 * 60 * 1000);
                const label = `📅 This Week (${formatDateRange(thisWeekStart, weekEnd)})`;
                if (!groups.has(label)) {
                    groups.set(label, []);
                }
                groups.get(label)!.push(session);
            } else if (sessionDay.getTime() >= lastWeekStart.getTime()) {
                // Last Week
                const weekEnd = new Date(lastWeekStart.getTime() + 6 * 24 * 60 * 60 * 1000);
                const label = `📅 Last Week (${formatDateRange(lastWeekStart, weekEnd)})`;
                if (!groups.has(label)) {
                    groups.set(label, []);
                }
                groups.get(label)!.push(session);
            } else if (sessionDay.getTime() >= twoWeeksAgoStart.getTime()) {
                // 2 Weeks Ago
                const weekEnd = new Date(twoWeeksAgoStart.getTime() + 6 * 24 * 60 * 60 * 1000);
                const label = `📅 2 Weeks Ago (${formatDateRange(twoWeeksAgoStart, weekEnd)})`;
                if (!groups.has(label)) {
                    groups.set(label, []);
                }
                groups.get(label)!.push(session);
            } else {
                // Older sessions - group by month
                const year = sessionDate.getFullYear();
                const month = sessionDate.getMonth();
                const monthKey = `${year}-${month.toString().padStart(2, '0')}`;
                
                if (!monthlyGroups.has(monthKey)) {
                    monthlyGroups.set(monthKey, { year, month, sessions: [] });
                }
                monthlyGroups.get(monthKey)!.sessions.push(session);
            }
        }

        // Sort monthly groups by date (most recent first) and add to groups
        const sortedMonths = Array.from(monthlyGroups.entries())
            .sort((a, b) => b[0].localeCompare(a[0])); // Descending order
        
        for (const [monthKey, data] of sortedMonths) {
            const monthLabel = `📅 ${monthNames[data.month]} ${data.year}`;
            groups.set(monthLabel, data.sessions);
        }

        // Move Archived and Deleted to end
        if (groups.has('📦 Archived')) {
            const archived = groups.get('📦 Archived')!;
            groups.delete('📦 Archived');
            if (archived.length > 0) {
                groups.set('📦 Archived', archived);
            }
        }
        
        // Add Deleted group at the end if there are deleted sessions
        if (deletedSessions.length > 0) {
            groups.set('🗑️ Deleted', deletedSessions);
        }

        return groups;
    }

    /**
     * Group archived sessions by date (for nested display under Archived parent)
     */
    private groupArchivedByDate(sessions: ChatSession[]): Map<string, ChatSession[]> {
        const groups: Map<string, ChatSession[]> = new Map();
        
        // Sort by most recent first
        const sortedSessions = [...sessions].sort((a, b) => b.timestamp - a.timestamp);
        
        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
        const dayOfWeek = now.getDay() === 0 ? 6 : now.getDay() - 1;
        const thisWeekStart = new Date(today.getTime() - dayOfWeek * 24 * 60 * 60 * 1000);
        const lastWeekStart = new Date(thisWeekStart.getTime() - 7 * 24 * 60 * 60 * 1000);
        
        const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
                           'July', 'August', 'September', 'October', 'November', 'December'];
        
        const monthlyGroups: Map<string, { year: number; month: number; sessions: ChatSession[] }> = new Map();

        for (const session of sortedSessions) {
            const sessionDate = new Date(session.timestamp);
            const sessionDay = new Date(sessionDate.getFullYear(), sessionDate.getMonth(), sessionDate.getDate());
            
            if (sessionDay.getTime() >= today.getTime()) {
                if (!groups.has('📅 Today')) groups.set('📅 Today', []);
                groups.get('📅 Today')!.push(session);
            } else if (sessionDay.getTime() >= yesterday.getTime()) {
                if (!groups.has('📅 Yesterday')) groups.set('📅 Yesterday', []);
                groups.get('📅 Yesterday')!.push(session);
            } else if (sessionDay.getTime() >= thisWeekStart.getTime()) {
                if (!groups.has('📅 This Week')) groups.set('📅 This Week', []);
                groups.get('📅 This Week')!.push(session);
            } else if (sessionDay.getTime() >= lastWeekStart.getTime()) {
                if (!groups.has('📅 Last Week')) groups.set('📅 Last Week', []);
                groups.get('📅 Last Week')!.push(session);
            } else {
                const year = sessionDate.getFullYear();
                const month = sessionDate.getMonth();
                const monthKey = `${year}-${month.toString().padStart(2, '0')}`;
                
                if (!monthlyGroups.has(monthKey)) {
                    monthlyGroups.set(monthKey, { year, month, sessions: [] });
                }
                monthlyGroups.get(monthKey)!.sessions.push(session);
            }
        }

        // Add monthly groups sorted by date (most recent first)
        const sortedMonths = Array.from(monthlyGroups.entries())
            .sort((a, b) => b[0].localeCompare(a[0]));
        
        for (const [, data] of sortedMonths) {
            const monthLabel = `📅 ${monthNames[data.month]} ${data.year}`;
            groups.set(monthLabel, data.sessions);
        }

        return groups;
    }

    async handleDrag(source: readonly ChatTreeItem[], dataTransfer: vscode.DataTransfer): Promise<void> {
        let content = '';
        for (const item of source) {
            if (item.session && !item.session.isDeleted && item.session.messages.length > 0) {
                content += HistoryTreeProvider._sessionToMarkdown(item.session);
            } else if (item.message) {
                const role = item.message.role === 'user' ? '👤 User' : '🤖 Assistant';
                content += `### ${role}\n*${new Date(item.message.timestamp).toLocaleTimeString()}*\n\n${item.message.content}\n\n---\n\n`;
            }
        }
        if (content) {
            dataTransfer.set('text/plain', new vscode.DataTransferItem(content));
        }
    }

    async handleDrop(): Promise<void> {
        // Not accepting drops
    }

    static _sessionToMarkdown(session: ChatSession): string {
        let md = `# ${session.title || 'Chat Session'}\n\n`;
        md += `**Session ID:** ${session.id}\n`;
        md += `**Created:** ${new Date(session.timestamp).toLocaleString()}\n`;
        md += `**Messages:** ${session.messages.length}\n\n---\n\n`;
        for (const msg of session.messages) {
            const roleLabel = msg.role === 'user' ? '👤 **User**' : '🤖 **Assistant**';
            md += `### ${roleLabel}\n*${new Date(msg.timestamp).toLocaleTimeString()}*\n\n${msg.content}\n\n---\n\n`;
        }
        return md;
    }
}
