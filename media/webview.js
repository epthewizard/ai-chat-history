// @ts-check
// ── SYNTAX HIGHLIGHTING ENGINE ──
// Token definitions per language. Each rule: [regex, tokenClass]
var LANG_RULES = (function() {
    var ts_rules = [
        [/\b(async|await|break|case|catch|class|const|continue|debugger|default|delete|do|else|export|extends|finally|for|from|function|if|import|in|instanceof|let|new|of|return|static|super|switch|this|throw|try|type|typeof|var|void|while|with|yield)\b/g, 'kw'],
        [/\b(boolean|number|string|null|undefined|true|false|any|never|unknown|object|symbol|bigint)\b/g, 'kw2'],
        [/\b(interface|enum|namespace|abstract|implements|declare|readonly|private|protected|public|override)\b/g, 'kw3'],
        [/(\/\/[^\n]*)/g, 'cm'],
        [/(\/\*[\s\S]*?\*\/)/g, 'cm'],
        [/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/g, 'str'],
        [/\b(0x[\da-fA-F]+|\d+\.?\d*(?:e[+-]?\d+)?)\b/g, 'num'],
        [/\b([A-Z][A-Za-z0-9_]*)\b/g, 'cls'],
        [/\b([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?=\()/g, 'fn'],
    ];
    var py_rules = [
        [/\b(and|as|assert|async|await|break|class|continue|def|del|elif|else|except|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|raise|return|try|while|with|yield)\b/g, 'kw'],
        [/\b(True|False|None|self|cls)\b/g, 'kw2'],
        [/(#[^\n]*)/g, 'cm'],
        [/("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g, 'str'],
        [/\b(\d+\.?\d*(?:e[+-]?\d+)?)\b/g, 'num'],
        [/\b([A-Z][A-Za-z0-9_]*)\b/g, 'cls'],
        [/\b([a-z_][a-zA-Z0-9_]*)\s*(?=\()/g, 'fn'],
    ];
    var sh_rules = [
        [/\b(if|then|else|elif|fi|for|while|do|done|case|esac|function|return|in|local|export|unset|source|exit|break|continue)\b/g, 'kw'],
        [/(#[^\n]*)/g, 'cm'],
        [/("(?:[^"\\]|\\.)*"|'[^']*')/g, 'str'],
        [/(\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\$\d+)/g, 'var'],
        [/\b(\d+)\b/g, 'num'],
    ];
    var json_rules = [
        [/("(?:[^"\\]|\\.)*")\s*(?=:)/g, 'jsonkey'],
        [/(?<=:)\s*("(?:[^"\\]|\\.)*")/g, 'str'],
        [/\b(true|false|null)\b/g, 'kw2'],
        [/\b(-?\d+\.?\d*(?:e[+-]?\d+)?)\b/g, 'num'],
    ];
    var css_rules = [
        [/([.#][a-zA-Z_-][a-zA-Z0-9_-]*)/g, 'cls'],
        [/\b([a-z-]+)\s*(?=:)/g, 'fn'],
        [/(\/\*[\s\S]*?\*\/)/g, 'cm'],
        [/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g, 'str'],
        [/\b(\d+(?:\.\d+)?(?:px|em|rem|%|vh|vw|pt|s|ms|deg)?)\b/g, 'num'],
        [/(#[0-9a-fA-F]{3,8})\b/g, 'num'],
    ];
    var sql_rules = [
        [/\b(SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|ON|AS|AND|OR|NOT|IN|IS|NULL|LIKE|ORDER|BY|GROUP|HAVING|LIMIT|OFFSET|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|INDEX|DROP|ALTER|ADD|COLUMN|PRIMARY|KEY|FOREIGN|REFERENCES|UNIQUE|DEFAULT|CONSTRAINT|DISTINCT|COUNT|SUM|AVG|MAX|MIN|CASE|WHEN|THEN|ELSE|END|WITH|UNION|ALL|EXISTS|COALESCE|CAST)\b/gi, 'kw'],
        [/(--[^\n]*)/g, 'cm'],
        [/('(?:[^'\\]|\\.)*')/g, 'str'],
        [/\b(\d+\.?\d*)\b/g, 'num'],
    ];
    var go_rules = [
        [/\b(break|case|chan|const|continue|default|defer|else|fallthrough|for|func|go|goto|if|import|interface|map|package|range|return|select|struct|switch|type|var)\b/g, 'kw'],
        [/\b(bool|byte|complex64|complex128|error|float32|float64|int|int8|int16|int32|int64|rune|string|uint|uint8|uint16|uint32|uint64|uintptr|true|false|nil|iota)\b/g, 'kw2'],
        [/(\/\/[^\n]*)/g, 'cm'],
        [/(\/\*[\s\S]*?\*\/)/g, 'cm'],
        [/("(?:[^"\\]|\\.)*"|`(?:[^`])*`)/g, 'str'],
        [/\b(\d+\.?\d*)\b/g, 'num'],
    ];
    return {
        ts: ts_rules, js: ts_rules, jsx: ts_rules, tsx: ts_rules,
        py: py_rules, python: py_rules,
        sh: sh_rules, bash: sh_rules, zsh: sh_rules, shell: sh_rules,
        json: json_rules, json5: json_rules,
        css: css_rules, scss: css_rules,
        sql: sql_rules,
        go: go_rules,
    };
})();

var TOKEN_COLORS = {
    kw:      '#569cd6',
    kw2:     '#4ec9b0',
    kw3:     '#c586c0',
    cm:      '#6a9955',
    str:     '#ce9178',
    num:     '#b5cea8',
    cls:     '#4ec9b0',
    fn:      '#dcdcaa',
    var:     '#9cdcfe',
    jsonkey: '#9cdcfe',
};

function highlightCode(code, lang) {
    var rules = LANG_RULES[lang ? lang.toLowerCase() : ''];
    if (!rules) { return code; }
    var matches = [];
    for (var ri = 0; ri < rules.length; ri++) {
        var rule = rules[ri];
        var re = new RegExp(rule[0].source, rule[0].flags);
        var color = TOKEN_COLORS[rule[1]];
        if (!color) { continue; }
        var m;
        while ((m = re.exec(code)) !== null) {
            var matchText = m[1] !== undefined ? m[1] : m[0];
            var start = m[1] !== undefined ? (m.index + m[0].indexOf(m[1])) : m.index;
            var end = start + matchText.length;
            matches.push({ start: start, end: end, color: color });
            if (re.lastIndex === m.index) { re.lastIndex++; }
        }
    }
    if (!matches.length) { return code; }
    matches.sort(function(a, b) { return a.start - b.start || b.end - a.end; });
    var filtered = [];
    var lastEnd = 0;
    for (var i = 0; i < matches.length; i++) {
        if (matches[i].start >= lastEnd) { filtered.push(matches[i]); lastEnd = matches[i].end; }
    }
    var out = '';
    var pos = 0;
    for (var j = 0; j < filtered.length; j++) {
        var fm = filtered[j];
        out += code.substring(pos, fm.start);
        out += '<span style="color:' + fm.color + '">' + code.substring(fm.start, fm.end) + '</span>';
        pos = fm.end;
    }
    return out + code.substring(pos);
}

(function() {
    var vscode = acquireVsCodeApi();
    var debounceTimer;
    var searchType = 'content';
    var currentQuery = '';
    var TOOL_MARKER = '\x00TOOL\x00';

    var searchPage   = document.getElementById('search-page');
    var chatPage     = document.getElementById('chat-page');
    var searchInput  = document.getElementById('searchInput');
    var statsText    = document.getElementById('statsText');
    var refreshBtn   = document.getElementById('refreshBtn');
    var resultsList  = document.getElementById('results-list');
    var sourceSelect = document.getElementById('sourceSelect');
    var contentBtn   = document.getElementById('contentBtn');
    var titleBtn     = document.getElementById('titleBtn');
    var backBtn      = document.getElementById('backBtn');
    var chatTitle    = document.getElementById('chatTitle');
    var msgContainer = document.getElementById('msgContainer');
    var popoutChatBtn = document.getElementById('popoutChatBtn');
    var currentSession = null;
    var currentHighlightIdx = -1;

    // Backtick chars — avoids any escape issues
    var TICK3 = String.fromCharCode(96, 96, 96);
    var TICK1 = String.fromCharCode(96);

    /* ── PAGE SWITCHING ── */
    function showSearchPage() {
        searchPage.style.display = 'flex';
        chatPage.style.display   = 'none';
    }
    function showChatPage(session, query, highlightIdx) {
        currentSession = session;
        currentHighlightIdx = typeof highlightIdx === 'number' ? highlightIdx : -1;
        searchPage.style.display = 'none';
        chatPage.style.display   = 'flex';
        chatTitle.textContent    = session.title || 'Chat Session';
        renderMessages(session.messages, query, highlightIdx);
        setTimeout(function() {
            var hl = msgContainer.querySelector('.message.highlighted');
            if (hl) { hl.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
            else    { msgContainer.scrollTop = 0; }
        }, 60);
    }

    backBtn.addEventListener('click', showSearchPage);
    popoutChatBtn.addEventListener('click', function() {
        if (currentSession) {
            vscode.postMessage({ type: 'popoutSession', session: currentSession, highlightIdx: currentHighlightIdx });
        }
    });

    /* ── TOGGLES ── */
    contentBtn.addEventListener('click', function() {
        searchType = 'content';
        contentBtn.classList.add('active');
        titleBtn.classList.remove('active');
        searchInput.placeholder = 'Search chat content...';
        searchInput.value = '';
        resultsList.innerHTML = '<div class="hint">Type to search chat content.</div>';
    });
    titleBtn.addEventListener('click', function() {
        searchType = 'title';
        titleBtn.classList.add('active');
        contentBtn.classList.remove('active');
        searchInput.placeholder = 'Search session titles...';
        searchInput.value = '';
        resultsList.innerHTML = '<div class="hint">Type to search session titles.</div>';
    });

    /* ── SEARCH INPUT ── */
    searchInput.addEventListener('input', function(e) {
        clearTimeout(debounceTimer);
        var query = e.target.value.trim();
        currentQuery = query;
        if (query.length < 2) {
            resultsList.innerHTML = '<div class="hint">Type at least 2 characters.</div>';
            return;
        }
        debounceTimer = setTimeout(function() {
            vscode.postMessage({ type: searchType === 'title' ? 'titleSearch' : 'search', query: query });
        }, 280);
    });

    refreshBtn.addEventListener('click', function() {
        statsText.textContent = 'Refreshing...';
        vscode.postMessage({ type: 'refresh' });
    });

    sourceSelect.addEventListener('change', function(e) {
        vscode.postMessage({ type: 'setSource', source: e.target.value });
        resultsList.innerHTML = '<div class="hint">Type to search ' + esc(sourceLabel(e.target.value)) + ' chat history.</div>';
        searchInput.value = '';
        currentQuery = '';
    });

    /* ── MESSAGES FROM EXTENSION ── */
    window.addEventListener('message', function(e) {
        var msg = e.data;
        if      (msg.type === 'results')        { renderResults(msg.results, msg.query); }
        else if (msg.type === 'sessionResults') { renderSessionResults(msg.sessions, msg.query); }
        else if (msg.type === 'stats')          { updateStats(msg); }
        else if (msg.type === 'showChat')       { showChatPage(msg.session, msg.query, msg.highlightIdx); }
    });

    // Tell the extension the webview is ready so it can send initial stats
    vscode.postMessage({ type: 'ready' });

    /* ── RENDER SEARCH RESULTS ── */
    function renderResults(results, query) {
        if (!results.length) {
            resultsList.innerHTML = '<div class="hint">No results for \u201c' + esc(query) + '\u201d</div>';
            return;
        }
        var html = '<div class="results-count">' + results.length + ' result' + (results.length !== 1 ? 's' : '') + ' for \u201c' + esc(query) + '\u201d</div>';
        for (var i = 0; i < results.length; i++) {
            var r = results[i];
            // Use precise match snippet from Fuse (centred on the actual match position)
            // Falls back to first-200-chars preview if no match indices were provided
            var snippet;
            if (r.matchSnippet) {
                var escaped = esc(r.matchSnippet);
                snippet = (r.matchRanges && r.matchRanges.length > 0)
                    ? highlightRanges(escaped, r.matchRanges)
                    : highlight(escaped, query);
            } else {
                var rawSnip = (r.preview || r.content.substring(0, 200)).replace(/\x00TOOL\x00[^\x00]*/g, '').trim();
                snippet = highlight(esc(rawSnip), query);
            }
            var roleLbl = r.role === 'user' ? 'You' : 'Copilot';
            if (r.role !== 'user') { roleLbl = sourceLabel(r.source); }
            var sourceBadge = r.source && r.source !== 'copilot' ? ' \u00b7 ' + sourceLabel(r.source) : '';
            var sessionLabel = r.sessionTitle ? '<div class="result-session">↗ ' + esc(r.sessionTitle) + '</div>' : '';
            html += '<div class="result-item ' + r.role + '" data-idx="' + i + '">'
                  + '<div class="result-topline">'
                  + '<div class="result-role ' + r.role + '">' + roleLbl + '</div>'
                  + '<button class="popout-btn" data-popout-idx="' + i + '" title="Open in editor tab">&#8599;</button>'
                  + '</div>'
                  + '<div class="result-snippet">' + snippet + '</div>'
                  + sessionLabel
                  + '<div class="result-meta">' + fmtTime(r.timestamp) + sourceBadge + '</div>'
                  + '</div>';
        }
        resultsList.innerHTML = html;
        var items = resultsList.querySelectorAll('.result-item');
        for (var j = 0; j < items.length; j++) {
            (function(idx) {
                items[idx].addEventListener('click', function() {
                    vscode.postMessage({ type: 'openMessage', message: results[idx] });
                });
            })(j);
        }
        var popoutItems = resultsList.querySelectorAll('[data-popout-idx]');
        for (var k = 0; k < popoutItems.length; k++) {
            (function(idx) {
                popoutItems[idx].addEventListener('click', function(e) {
                    e.stopPropagation();
                    vscode.postMessage({ type: 'popoutMessage', message: results[idx] });
                });
            })(Number(popoutItems[k].getAttribute('data-popout-idx')));
        }
    }

    function renderSessionResults(sessions, query) {
        if (!sessions.length) {
            resultsList.innerHTML = '<div class="hint">No sessions matching \u201c' + esc(query) + '\u201d</div>';
            return;
        }
        var html = '<div class="results-count">' + sessions.length + ' session' + (sessions.length !== 1 ? 's' : '') + ' matching \u201c' + esc(query) + '\u201d</div>';
        for (var i = 0; i < sessions.length; i++) {
            var s = sessions[i];
            var n = s.messages ? s.messages.length : 0;
            var sourceBadge = s.source && s.source !== 'copilot' ? ' \u00b7 ' + sourceLabel(s.source) : '';
            html += '<div class="session-item" data-idx="' + i + '">'
                  + '<div class="session-topline">'
                  + '<div class="session-item-title">' + highlight(esc(s.title || ''), query) + '</div>'
                  + '<button class="popout-btn" data-session-popout-idx="' + i + '" title="Open in editor tab">&#8599;</button>'
                  + '</div>'
                  + '<div class="session-item-meta">' + n + ' message' + (n !== 1 ? 's' : '') + ' \u00b7 ' + fmtTime(s.timestamp) + sourceBadge + '</div>'
                  + '</div>';
        }
        resultsList.innerHTML = html;
        var items = resultsList.querySelectorAll('.session-item');
        for (var j = 0; j < items.length; j++) {
            (function(idx) {
                items[idx].addEventListener('click', function() {
                    vscode.postMessage({ type: 'openSession', session: sessions[idx] });
                });
            })(j);
        }
        var sessionPopoutItems = resultsList.querySelectorAll('[data-session-popout-idx]');
        for (var k = 0; k < sessionPopoutItems.length; k++) {
            (function(idx) {
                sessionPopoutItems[idx].addEventListener('click', function(e) {
                    e.stopPropagation();
                    vscode.postMessage({ type: 'popoutSession', session: sessions[idx], highlightIdx: -1 });
                });
            })(Number(sessionPopoutItems[k].getAttribute('data-session-popout-idx')));
        }
    }

    /* ── RENDER CHAT MESSAGES ── */
    function renderMessages(messages, query, highlightIdx) {
        var html = '';
        for (var i = 0; i < messages.length; i++) {
            var m    = messages[i];
            var isHl = (i === highlightIdx);
            var isUser = m.role === 'user';
            var icon = isUser ? '\uD83D\uDC64' : '\uD83E\uDD16';
            var name = isUser ? 'You' : sourceLabel(m.source);
            var rawContent = m.content || '';
            var isEmpty = rawContent.trim() === '';
            // Pass query to ALL messages so every match is highlighted across the session
            var body = isEmpty && !isUser
                ? '<div class="empty-response">Response data not captured for this session. The agent may have been interrupted before writing to storage.</div>'
                : renderMarkdown(rawContent, query);
            html += '<div class="message ' + m.role + (isHl ? ' highlighted' : '') + (isEmpty && !isUser ? ' empty-msg' : '') + '" id="msg-' + i + '">'
                  + '<div class="msg-header">'
                  + '<span class="msg-icon">' + icon + '</span>'
                  + '<span class="msg-name">' + name + '</span>'
                  + '<span class="msg-time">' + fmtTime(m.timestamp) + '</span>'
                  + '</div>'
                  + '<div class="msg-body">' + body + '</div>'
                  + '</div>';
        }
        if (!html) { html = '<div class="hint">No messages in this session.</div>'; }
        msgContainer.innerHTML = html;
        // Wire copy buttons
        msgContainer.querySelectorAll('.copy-code-btn').forEach(function(btn) {
            btn.addEventListener('click', function(e) {
                e.stopPropagation();
                var codeEl = btn.closest('.code-block').querySelector('pre code');
                navigator.clipboard.writeText(codeEl ? codeEl.textContent : '').then(function() {
                    btn.textContent = 'Copied!';
                    setTimeout(function() { btn.textContent = 'Copy'; }, 1500);
                });
            });
        });
        // Wire file-link clicks
        msgContainer.querySelectorAll('.file-link').forEach(function(el) {
            el.addEventListener('click', function(e) {
                e.stopPropagation();
                var p = el.getAttribute('data-path');
                var l = el.getAttribute('data-line');
                if (p) { vscode.postMessage({ type: 'openFile', path: p, line: l || '' }); }
            });
        });
    }

    /* ── MARKDOWN RENDERER ── */
    function renderMarkdown(text, hlQuery) {
        if (!text) { return ''; }
        var stash = [];

        // ── 0. Handle TOOL_MARKER segments (from tool invocations in chatHistoryProvider)
        var toolParts = text.split(TOOL_MARKER);
        var rebuilt = toolParts[0];
        for (var ti = 1; ti < toolParts.length; ti++) {
            var toolMsg = toolParts[ti].trim();
            var ph0 = '\x01F' + stash.length + '\x01';
            stash.push(renderToolMsg(toolMsg));
            rebuilt += ph0;
        }
        text = rebuilt;

        // ── 1. File links: "Reading [](file://path#frag), lines X to Y"
        text = text.replace(/Reading \[\]\(file:\/\/([^)#\s]+)(?:#([^)\s]+))?\)(,\s*lines?\s+(\d+)\s+to\s+\d+)?/g, function(m, rawPath, frag, _, startLine) {
            var decoded = decodeURIComponent(rawPath);
            var lineNum = (frag && frag.match(/^L?(\d+)/)) ? frag.match(/^L?(\d+)/)[1] : (startLine || '');
            var ph = '\x01F' + stash.length + '\x01';
            stash.push(makeFileChip(decoded, lineNum));
            return ph;
        });

        // ── 1b. Any remaining [label](file://...) links
        text = text.replace(/\[([^\]]*)\]\(file:\/\/([^)#\s]+)(?:#([^)\s]+))?\)/g, function(m, label, rawPath, frag) {
            var decoded = decodeURIComponent(rawPath);
            var lineNum = (frag && frag.match(/^L?(\d+)/)) ? frag.match(/^L?(\d+)/)[1] : '';
            var displayName = label || decoded.split('/').pop();
            var ph = '\x01F' + stash.length + '\x01';
            stash.push(makeFileChip(decoded, lineNum, displayName));
            return ph;
        });

        // ── 2. Fenced code blocks (with syntax highlighting)
        var codeOut = '';
        var pos = 0;
        while (pos < text.length) {
            var t3 = text.indexOf(TICK3, pos);
            if (t3 === -1) { codeOut += text.substring(pos); break; }
            codeOut += text.substring(pos, t3);
            var end3 = text.indexOf(TICK3, t3 + 3);
            if (end3 === -1) { codeOut += text.substring(t3); break; }
            var inner = text.substring(t3 + 3, end3);
            var nl = inner.indexOf('\n');
            var lang = (nl >= 0 ? inner.substring(0, nl) : '').trim() || 'text';
            var rawCode = (nl >= 0 ? inner.substring(nl + 1) : inner).replace(/\n$/, '');
            var escapedCode = esc(rawCode);
            var coloredCode = highlightCode(escapedCode, lang);
            var ph = '\x01B' + stash.length + '\x01';
            stash.push(
                '<div class="code-block">'
                + '<div class="code-header"><span class="code-lang">' + esc(lang) + '</span>'
                + '<button class="copy-code-btn">Copy</button></div>'
                + '<pre><code class="lang-' + esc(lang) + '">' + coloredCode + '</code></pre>'
                + '</div>'
            );
            codeOut += ph;
            pos = end3 + 3;
        }
        text = codeOut;

        // ── 3. Inline code
        var inlineOut = '';
        var pos2 = 0;
        while (pos2 < text.length) {
            var t1 = text.indexOf(TICK1, pos2);
            if (t1 === -1) { inlineOut += text.substring(pos2); break; }
            if (text.charCodeAt(t1 - 1) === 1) { inlineOut += text[t1]; pos2 = t1 + 1; continue; }
            inlineOut += text.substring(pos2, t1);
            var end1 = text.indexOf(TICK1, t1 + 1);
            if (end1 === -1) { inlineOut += text.substring(t1); break; }
            var inCode = text.substring(t1 + 1, end1);
            var ph2 = '\x01I' + stash.length + '\x01';
            stash.push('<code class="inline">' + esc(inCode) + '</code>');
            inlineOut += ph2;
            pos2 = end1 + 1;
        }
        text = inlineOut;

        // ── 4. Escape remaining HTML
        var s = esc(text);

        // ── 5. Highlight query matches
        if (hlQuery) { s = highlight(s, hlQuery); }

        // ── 6. Markdown transforms
        s = s.replace(/^#{4} (.+)$/mg,  '<h4>$1</h4>');
        s = s.replace(/^### (.+)$/mg,   '<h3>$1</h3>');
        s = s.replace(/^## (.+)$/mg,    '<h2>$1</h2>');
        s = s.replace(/^# (.+)$/mg,     '<h1>$1</h1>');
        s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>');
        s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
        s = s.replace(/\*([^*\n]+)\*/g,     '<em>$1</em>');
        s = s.replace(/~~([^~\n]+)~~/g,     '<del>$1</del>');
        s = s.replace(/^&gt; (.+)$/mg,  '<blockquote>$1</blockquote>');
        s = s.replace(/^(\s*)[-*] (.+)$/mg, '$1<li>$2</li>');
        s = s.replace(/^(\s*)\d+\. (.+)$/mg, '$1<li class="ol">$2</li>');
        s = s.replace(/(<li(?:\s[^>]*)?>[\s\S]*?<\/li>\n?)+/g, function(m) {
            var isOl = m.indexOf('<li class="ol">') !== -1;
            return isOl ? '<ol>' + m.replace(/ class="ol"/g, '') + '</ol>'
                        : '<ul>' + m + '</ul>';
        });
        s = s.replace(/^---$/mg, '<hr>');
        s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1 &#8599;</a>');
        s = s.replace(/\n\n+/g, '</p><p>');
        s = '<p>' + s + '</p>';
        s = s.replace(/<p>\s*<\/p>/g, '');
        s = s.replace(/<p>(\s*(<h[1-6]|<ul|<ol|<blockquote|<hr|<div))/g, '$1');
        s = s.replace(/((<\/h[1-6]>|<\/ul>|<\/ol>|<\/blockquote>|<hr>)\s*)<\/p>/g, '$1');
        s = s.replace(/\n/g, '<br>');

        // ── 7. Restore stash
        for (var k = 0; k < stash.length; k++) {
            var re = new RegExp('\x01[BIFT]' + k + '\x01', 'g');
            s = s.replace(re, stash[k]);
        }
        return s;
    }

    /* ── TOOL MESSAGE RENDERER ── */
    function unescapeMarkdown(text) {
        // Remove backslash escapes: \* \_ \- \~ \` \[ \] \( \) \! etc.
        return text.replace(/\\([\\`*_{}\[\]()#+\-.!|~>])/g, '$1');
    }

    function renderToolMsg(rawMsg) {
        if (!rawMsg) { return ''; }
        var clean = unescapeMarkdown(rawMsg);
        var isTerminal = /^Running\b/.test(clean);
        var isRead     = /^(?:Reading|Read)\b|\bSearching\b|\bSearched\b|\bChecking\b/.test(clean);
        var isEdit     = /^(?:Applying|Applied|Editing|Writing|Written|Creating|Created|Deleting|Deleted|Replacing|Replaced|Ran\b)/.test(clean);
        var isTodo     = /^(?:Created|Added|Updated|Completed|Starting|Marking)\b.*(?:todo|task)/i.test(clean);
        var icon = isTerminal ? '⬥' : isRead ? '◉' : isEdit ? '✎' : isTodo ? '✓' : '◈';
        var cls  = isTerminal ? 'tool-terminal' : isRead ? 'tool-read' : isEdit ? 'tool-edit' : isTodo ? 'tool-todo' : 'tool-generic';
        return '<div class="tool-action ' + cls + '"><span class="tool-icon">' + icon + '</span><span class="tool-text">' + renderInlineTool(clean) + '</span></div>';
    }

    function renderInlineTool(text) {
        var stash2 = [];
        // file:// links
        text = text.replace(/\[([^\]]*)\]\(file:\/\/([^)#\s]+)(?:#([^)\s]+))?\)/g, function(m, label, rawPath, frag) {
            var decoded = decodeURIComponent(rawPath);
            var lineNum = (frag && frag.match(/^L?(\d+)/)) ? frag.match(/^L?(\d+)/)[1] : '';
            var displayName = label || decoded.split('/').pop();
            var ph = '\x02' + stash2.length + '\x02';
            stash2.push(makeFileChip(decoded, lineNum, displayName));
            return ph;
        });
        // Backtick inline code
        var out = '';
        var pos = 0;
        while (pos < text.length) {
            var t1 = text.indexOf(TICK1, pos);
            if (t1 === -1) { out += text.substring(pos); break; }
            out += text.substring(pos, t1);
            var end1 = text.indexOf(TICK1, t1 + 1);
            if (end1 === -1) { out += text.substring(t1); break; }
            var inCode = text.substring(t1 + 1, end1);
            var ph = '\x02' + stash2.length + '\x02';
            stash2.push('<code class="inline">' + esc(inCode) + '</code>');
            out += ph;
            pos = end1 + 1;
        }
        text = esc(out);
        for (var k = 0; k < stash2.length; k++) {
            text = text.split('\x02' + k + '\x02').join(stash2[k]);
        }
        return text;
    }

    /* ── FILE CHIP ── */
    function makeFileChip(filePath, lineNum, displayLabel) {
        var fileName = displayLabel || filePath.split('/').pop();
        var label = lineNum ? (fileName + ':' + lineNum) : fileName;
        var ext = (filePath.split('.').pop() || '').toLowerCase().split('?')[0];
        var extColors = {
            ts: '#3178c6', tsx: '#3178c6', js: '#f0db4f', jsx: '#61dafb',
            py: '#3572a5', rs: '#dea584', go: '#00add8', java: '#b07219',
            css: '#563d7c', scss: '#c6538c', html: '#e34c26', json: '#f5a623',
            md: '#083fa1', sh: '#89e051', bash: '#89e051', sql: '#e38c00',
            yaml: '#cb171e', yml: '#cb171e', toml: '#9c4221', rb: '#701516',
        };
        var dotColor = extColors[ext] || '#4fc1ff';
        return '<span class="file-link" data-path="' + esc(filePath) + '" data-line="' + esc(lineNum || '') + '" title="' + esc(filePath) + '">'
             + '<span class="file-ext-dot" style="background:' + dotColor + '"></span>'
             + esc(label)
             + '</span>';
    }

    /* ── UTILS ── */
    function updateStats(msg) {
        var source = msg.activeSource || 'all';
        if (sourceSelect && sourceSelect.value !== source) {
            sourceSelect.value = source;
        }
        if (Array.isArray(msg.sources) && sourceSelect) {
            for (var i = 0; i < sourceSelect.options.length; i++) {
                var opt = sourceSelect.options[i];
                var sourceInfo = msg.sources.find(function(s) { return s.id === opt.value; });
                if (sourceInfo) {
                    opt.textContent = sourceInfo.label + ' (' + sourceInfo.sessions + ')';
                }
            }
        }
        statsText.textContent = sourceLabel(source) + ': ' + msg.sessions + ' sessions \u00b7 ' + msg.messages + ' messages';
    }
    function sourceLabel(source) {
        if (source === 'copilot') { return 'Copilot'; }
        if (source === 'codex') { return 'Codex'; }
        if (source === 'claude') { return 'Claude'; }
        return 'All sources';
    }
    function esc(text) {
        if (text == null) { return ''; }
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }
    function highlight(html, query) {
        if (!query) { return html; }
        var re = new RegExp('(' + escRe(esc(query)) + ')', 'gi');
        return html.replace(/>([^<]+)</g, function(m, inner) {
            return '>' + inner.replace(re, '<mark>$1</mark>') + '<';
        });
    }
    // Highlight exact character ranges (from Fuse.js match indices)
    // ranges: array of [start, end] pairs (end is inclusive, like Fuse returns)
    function highlightRanges(html, ranges) {
        if (!ranges || !ranges.length) { return html; }
        // Build a flat array of positions to wrap
        var out = '';
        var pos = 0;
        // Sort ranges by start position
        var sorted = ranges.slice().sort(function(a, b) { return a[0] - b[0]; });
        for (var ri = 0; ri < sorted.length; ri++) {
            var s = sorted[ri][0];
            var e = sorted[ri][1] + 1; // end is inclusive in Fuse, exclusive here
            if (s > html.length) { break; }
            if (s > pos) { out += html.substring(pos, s); }
            out += '<mark>' + html.substring(Math.max(pos, s), Math.min(e, html.length)) + '</mark>';
            pos = Math.min(e, html.length);
        }
        if (pos < html.length) { out += html.substring(pos); }
        return out;
    }
    function escRe(s) {
        return s.replace(/[.*+?^{}()|$[\]\\]/g, '\\$&');
    }
    function fmtTime(ts) {
        if (!ts) { return ''; }
        var d   = new Date(ts);
        var now = new Date();
        if (d.toDateString() === now.toDateString()) {
            return 'Today ' + d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
        }
        return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
})();
