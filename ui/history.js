(() => {
    const list = document.getElementById("historyList");
    if (!list) return;

    const entries = [];
    let current = null;
    let nextId = 1;
    let onLoad = null;
    let onNavigate = null;
    let selectedNavigation = null;
    let duplicateHighlights = new Set();

    function configureNavigation(element, entry, nodeId, title) {
        element.type = "button";
        element.dataset.historyNavigate = String(entry.id);
        element.dataset.historyNode = String(nodeId);
        element.dataset.navigationSelected = String(
            selectedNavigation?.entryId === entry.id
            && selectedNavigation?.nodeId === String(nodeId)
        );

        element.setAttribute?.("aria-label", `Navigate to ${title}`);
    }

    function updateNavigationSelection() {
        for (const element of list.querySelectorAll?.("[data-history-navigate]") ?? []) {
            element.dataset.navigationSelected = String(
                selectedNavigation?.entryId === Number(element.dataset.historyNavigate)
                && selectedNavigation?.nodeId === element.dataset.historyNode
            );
        }
    }

    function clearNavigation() {
        selectedNavigation = null;
        updateNavigationSelection();
    }

    // Only the active execution needs a mutable lookup index.
    // The ranges themselves belong to retained history nodes.
    const outputOwners = new Map();

    function registerOutputOwner(section, tool = null) {
        const node = tool ?? section;

        node.rawOutputRanges = [];
        node.processedOutputRanges = [];

        if (!tool) {
            node.rawSectionOutputRanges = [];
            node.processedSectionOutputRanges = [];
        }

        outputOwners.set(node.id, { section, tool });
    }

    function appendOutputRange(ranges, start, length) {
        if (!length) return;

        const end = start + length;
        const previous = ranges.at(-1);

        if (previous?.end === start) {
            previous.end = end;
        } else {
            ranges.push({ start, end });
        }
    }

    function appendNodeOutput(node, rawStart, rawLength, processedStart, processedLength) {
        if (!node) return;

        node.rawOutputRanges ??= [];
        node.processedOutputRanges ??= [];

        appendOutputRange(node.rawOutputRanges, rawStart, rawLength);
        appendOutputRange(node.processedOutputRanges, processedStart, processedLength);
    }

    function recordShellPart(entry, value) {
        const cursor = entry.shellNavigationCursor;

        if (!cursor || !value.length) return;

        const rawStart = cursor.raw;
        const processedStart = cursor.processed;

        // Verify the exact physical source at the recorded offsets.
        // This is a validation, not a search for matching text.
        if (entry.rawOutput.slice(rawStart, rawStart + value.length) !== value
            || entry.processedOutput.slice(processedStart, processedStart + value.length) !== value) {
            entry.shellNavigationCursor = null;
            return;
        }

        appendNodeOutput(entry.activeShellSection, rawStart, value.length,
            processedStart, value.length);

        appendNodeOutput(entry.activeShellChild, rawStart, value.length,
            processedStart, value.length);

        cursor.raw += value.length;
        cursor.processed += value.length;
    }

    function prepareShellOutput(entry, text, processedText, stream) {
        const human = stream === "processed";

        if (!human || text !== processedText) {
            // Generated UI headers, footers and any independently
            // transformed frames must not be joined to partial lines.
            flushLineBuffer(entry, "shellLineBuffer", false);
            entry.shellNavigationCursor = null;
            entry.shellNavigationEnd = null;
        }

        if (!human) return;

        const rawStart = entry.rawOutput.length;
        const processedStart = entry.processedOutput.length;

        appendNodeOutput(entry.shellNavigation, rawStart, text.length,
            processedStart, processedText.length);

        if (text !== processedText) return;

        const previous = entry.shellNavigationEnd;

        if (!previous || previous.raw !== rawStart
            || previous.processed !== processedStart) {
            flushLineBuffer(entry, "shellLineBuffer", false);

            entry.shellNavigationCursor = {
                raw: rawStart, processed: processedStart
            };
        }

        entry.shellNavigationEnd = {
            raw: rawStart + text.length,
            processed: processedStart + processedText.length
        };
    }

    function recordFooterNavigation(entry, text, processedText, metadata) {
        if (!["agent", "hotfix"].includes(entry.mode) || metadata.kind !== "structural"
            || text !== processedText || !Array.isArray(metadata.navigationMarkers)) {
            return;
        }

        for (const marker of metadata.navigationMarkers) {
            if (marker?.kind !== "omission-footer"
                || !Number.isSafeInteger(marker.start)
                || !Number.isSafeInteger(marker.end)
                || marker.start < 0 || marker.end <= marker.start
                || marker.end > text.length) {
                continue;
            }

            const record = outputOwners.get(marker.sectionId);

            if (!record || record.tool !== null) continue;

            const section = record.section;
            const length = marker.end - marker.start;

            section.rawOmissionFooterRanges ??= [];
            section.processedOmissionFooterRanges ??= [];

            appendOutputRange(section.rawOmissionFooterRanges,
                entry.rawOutput.length + marker.start, length);

            appendOutputRange(section.processedOmissionFooterRanges,
                entry.processedOutput.length + marker.start, length);
        }
    }

    function recordOwnedOutput(entry, text, processedText, owner) {
        if (!["agent", "hotfix"].includes(entry.mode) || !owner
            || typeof owner.sectionId !== "string"
            || (owner.toolId !== null && typeof owner.toolId !== "string")) {
            return;
        }

        const sectionRecord = outputOwners.get(owner.sectionId);

        if (!sectionRecord || sectionRecord.tool !== null) return;

        const section = sectionRecord.section;
        let tool = null;

        if (owner.toolId !== null) {
            const toolRecord = outputOwners.get(owner.toolId);

            // Never attribute output to an unrelated tool or section.
            if (!toolRecord?.tool || toolRecord.section !== section) return;

            tool = toolRecord.tool;
        }

        const rawStart = entry.rawOutput.length;
        const processedStart = entry.processedOutput.length;

        appendOutputRange(section.rawOutputRanges, rawStart, text.length);
        appendOutputRange(section.processedOutputRanges, processedStart, processedText.length);

        if (tool) {
            appendOutputRange(tool.rawOutputRanges, rawStart, text.length);
            appendOutputRange(tool.processedOutputRanges, processedStart, processedText.length);
        } else {
            appendOutputRange(section.rawSectionOutputRanges, rawStart, text.length);
            appendOutputRange(section.processedSectionOutputRanges, processedStart, processedText.length);

            if (owner.navigationRole === "skip-policy") {
                section.rawSkipPolicyRanges ??= [];
                section.processedSkipPolicyRanges ??= [];

                appendOutputRange(section.rawSkipPolicyRanges, rawStart, text.length);
                appendOutputRange(section.processedSkipPolicyRanges, processedStart, processedText.length);
            }
        }
    }

    function clone(value) {
        return value == null ? value : JSON.parse(JSON.stringify(value));
    }

    function createSection(id, title, status = "pending") {
        return { id, title, status, lines: 0, chars: 0, children: [], error: null, _hasPartialLine: false, _pendingCR: false };
    }

    // Masks strings and comments while preserving source positions.
    function maskPowerShellSource(source) {
        const chars = source.split("");
        let i = 0;

        while (i < source.length) {
            if (source.startsWith("<#", i)) {
                const end = source.indexOf("#>", i + 2);
                const stop = end < 0 ? source.length : end + 2;

                for (let j = i; j < stop; j++) {
                    if (chars[j] !== "\n" && chars[j] !== "\r") chars[j] = " ";
                }

                i = stop;
                continue;
            }

            if (source[i] === "#") {
                const start = i;

                while (i < source.length && source[i] !== "\n" && source[i] !== "\r") i++;

                for (let j = start; j < i; j++) chars[j] = " ";

                continue;
            }

            const quote = source[i];

            if (quote === "'" || quote === '"') {
                const start = i++;

                while (i < source.length) {
                    if (quote === '"' && source[i] === "`") {
                        i = Math.min(i + 2, source.length);
                        continue;
                    }

                    if (quote === "'" && source[i] === "'" && source[i + 1] === "'") {
                        i += 2;
                        continue;
                    }

                    if (source[i] === quote) {
                        i++;
                        break;
                    }

                    i++;
                }

                for (let j = start; j < i; j++) {
                    if (chars[j] !== "\n" && chars[j] !== "\r") chars[j] = " ";
                }

                continue;
            }

            i++;
        }

        return chars.join("");
    }

    function findMatchingDelimiter(source, start, opening, closing) {
        let depth = 0;

        for (let i = start; i < source.length; i++) {
            if (source[i] === opening) {
                depth++;
            } else if (source[i] === closing) {
                depth--;

                if (depth === 0) return i;
            }
        }

        return -1;
    }

    function findPowerShellLoops(masked) {
        const loops = [];
        const pattern = /\b(?:foreach|for|while)\b/gi;

        let match;

        while ((match = pattern.exec(masked))) {
            const afterKeyword = masked[pattern.lastIndex] || "";

            if (afterKeyword && !/[\s(]/.test(afterKeyword)) continue;

            const openParen = masked.indexOf("(", pattern.lastIndex);
            if (openParen < 0) continue;

            const closeParen = findMatchingDelimiter(masked, openParen, "(", ")");
            if (closeParen < 0) continue;

            let openBrace = closeParen + 1;

            while (openBrace < masked.length && /\s/.test(masked[openBrace])) {
                openBrace++;
            }

            if (masked[openBrace] !== "{") continue;

            const closeBrace = findMatchingDelimiter(masked, openBrace, "{", "}");
            if (closeBrace < 0) continue;

            loops.push({
                start: match.index,
                end: closeBrace,
                bodyStart: openBrace + 1,
                bodyEnd: closeBrace
            });
        }

        return loops;
    }

    // Extracts quoted strings containing section separators.
    function extractSectionLiterals(source) {
        const literals = [];
        let i = 0;

        while (i < source.length) {
            if (source.startsWith("<#", i)) {
                const end = source.indexOf("#>", i + 2);
                i = end < 0 ? source.length : end + 2;
                continue;
            }

            if (source[i] === "#") {
                while (i < source.length && source[i] !== "\n" && source[i] !== "\r") i++;
                continue;
            }

            const quote = source[i];

            if (quote !== "'" && quote !== '"') {
                i++;
                continue;
            }

            const start = i++;
            let value = "";

            while (i < source.length) {
                if (quote === '"' && source[i] === "`" && i + 1 < source.length) {
                    value += source.slice(i, i + 2);
                    i += 2;
                    continue;
                }

                if (quote === "'" && source[i] === "'" && source[i + 1] === "'") {
                    value += "'";
                    i += 2;
                    continue;
                }

                if (source[i] === quote) {
                    i++;
                    break;
                }

                value += source[i++];
            }

            const marker = value.match(/={3,}\s*([\s\S]*?)\s*={3,}/);

            if (marker) {
                const title = marker[1].replace(/`[nr]/gi, " ").replace(/\s+/g, " ").trim();

                if (title) literals.push({ position: start, title });
            }
        }

        return literals;
    }

    function createHeadingMatcher(template) {
        const variablePattern = /^(\$\{[^}]+\}|\$[A-Za-z_][\w:]*|\$\([\s\S]*\))$/;
        const tokens = String(template).split(/(\$\{[^}]+\}|\$[A-Za-z_][\w:]*|\$\([^)]*\))/g);

        const pattern = tokens.map(token => {
            if (variablePattern.test(token)) return ".+?";
            return token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        }).join("");

        return new RegExp(`^${pattern}$`, "i");
    }

    function planShellSections(script) {
        const source = String(script ?? "");
        const masked = maskPowerShellSource(source);
        const loops = findPowerShellLoops(masked);
        const literals = extractSectionLiterals(source);

        const plans = [];
        const loopPlans = new Map();

        for (const literal of literals) {
            const containingLoops = loops
                .filter(loop => literal.position > loop.bodyStart && literal.position < loop.bodyEnd)
                .sort((a, b) => (a.end - a.start) - (b.end - b.start));

            const loop = containingLoops[0];

            if (loop) {
                let plan = loopPlans.get(loop.start);

                if (!plan) {
                    const section = createSection(`shell-loop-${nextId++}`, literal.title);
                    section.kind = "loop";

                    plan = {
                        kind: "loop",
                        section,
                        matchers: [],
                        position: literal.position
                    };

                    loopPlans.set(loop.start, plan);
                    plans.push(plan);
                }

                plan.matchers.push(createHeadingMatcher(literal.title));
            } else {
                const section = createSection(`shell-${nextId++}`, literal.title);

                plans.push({
                    kind: "static",
                    section,
                    matcher: createHeadingMatcher(literal.title),
                    position: literal.position
                });
            }
        }

        plans.sort((a, b) => a.position - b.position);

        return plans;
    }

    function matchesShellPlan(plan, title) {
        if (!plan) return false;

        if (plan.kind === "loop") {
            return plan.matchers.some(matcher => matcher.test(title));
        }

        return plan.matcher.test(title);
    }

    function closeActiveShellChild(entry, status) {
        const child = entry.activeShellChild;
        if (!child) return;

        flushSectionStats(child);

        if (child.status !== "failed") {
            child.status = status;
        }

        entry.activeShellChild = null;
    }

    function closeActiveShell(entry, status) {
        closeActiveShellChild(entry, status);

        const section = entry.activeShellSection;

        if (section) {
            flushSectionStats(section);

            if (section.status !== "failed") {
                section.status = status;
            }
        }

        entry.activeShellSection = null;
        entry.activeShellPlan = null;
    }

    function activateShellPlan(entry, plan, title) {
        entry.activeShellPlan = plan;
        entry.activeShellSection = plan.section;

        if (plan.section.status !== "failed") {
            plan.section.status = "running";
        }

        if (plan.kind === "loop") {
            const child = createSection(`shell-iteration-${nextId++}`, title, "running");
            child.kind = "iteration";

            plan.section.children.push(child);
            entry.activeShellChild = child;
        } else {
            entry.activeShellChild = null;
        }
    }

    function startShellHeading(entry, title) {
        const activePlan = entry.activeShellPlan;

        // Another iteration of the currently active loop.
        if (activePlan?.kind === "loop" && matchesShellPlan(activePlan, title)) {
            closeActiveShellChild(entry, "done");

            const child = createSection(`shell-iteration-${nextId++}`, title, "running");
            child.kind = "iteration";

            entry.activeShellSection.children.push(child);
            entry.activeShellChild = child;

            if (entry.activeShellSection.status !== "failed") {
                entry.activeShellSection.status = "running";
            }

            return;
        }

        // A non-matching heading means the previous loop has ended.
        const startIndex = activePlan?.kind === "loop"
            ? entry.shellPlanIndex + 1
            : entry.shellPlanIndex;

        closeActiveShell(entry, "done");

        let matchIndex = -1;

        for (let i = Math.max(0, startIndex); i < entry.shellPlan.length; i++) {
            if (matchesShellPlan(entry.shellPlan[i], title)) {
                matchIndex = i;
                break;
            }
        }

        if (matchIndex >= 0) {
            const plan = entry.shellPlan[matchIndex];

            entry.shellPlanIndex = plan.kind === "loop" ? matchIndex : matchIndex + 1;
            activateShellPlan(entry, plan, title);
            return;
        }

        // Fallback for dynamically generated headings that were not detected during pre-scan.
        const section = createSection(`shell-${nextId++}`, title, "running");

        entry.sections.push(section);
        entry.activeShellSection = section;
        entry.activeShellChild = null;
        entry.activeShellPlan = null;
    }

    function isTimeoutSignal(signal) {
        return /timeout|timed.?out/i.test(String(signal ?? ""));
    }

    function isInterruptedSignal(signal) {
        return signal === "stopped" || isTimeoutSignal(signal);
    }

    function addSectionText(section, text) {
        if (!section || !text) return;

        section.chars += text.length;

        // A trailing CR was already counted as a line ending. An LF at
        // the beginning of the next chunk completes that same CRLF.
        let start = section._pendingCR && text[0] === "\n" ? 1 : 0;

        const breaks = /\r\n|\r|\n/g;
        breaks.lastIndex = start;

        let match;

        while ((match = breaks.exec(text)) !== null) {
            section.lines++;
            section._hasPartialLine = false;
            start = breaks.lastIndex;
        }

        if (start < text.length) {
            section._hasPartialLine = true;
        }

        section._pendingCR = text.endsWith("\r");
    }

    function flushSectionStats(section) {
        if (!section) return;

        if (section._hasPartialLine) section.lines++;

        section._hasPartialLine = false;
        section._pendingCR = false;
    }

    function closeShellSection(entry, nested, status) {
        const property = nested ? "activeNestedSection" : "activeShellSection";
        const section = entry[property];

        if (!section) return;

        flushSectionStats(section);

        if (section.status !== "failed") {
            section.status = status;
        }

        entry[property] = null;
    }

    function processLine(entry, line, ending, nested) {
        const match = line.match(/^\s*={3,}\s*(.*?)\s*={3,}\s*$/);

        if (!nested) {
            if (match && match[1].trim()) {
                startShellHeading(entry, match[1].trim());
                return;
            }

            addSectionText(entry.activeShellChild || entry.activeShellSection, line + ending);
            return;
        }

        if (match && match[1].trim()) {
            closeShellSection(entry, true, "done");

            const parent = entry.activeAgentTool || entry.activeAgentSection;
            if (!parent) return;

            const section = createSection(`dynamic-${nextId++}`, match[1].trim(), "running");
            parent.children.push(section);
            entry.activeNestedSection = section;
            return;
        }

        const target = entry.activeNestedSection;
        addSectionText(target, line + ending);
    }

    const MAX_HEADING_CHARS = 64 * 1024;

    function feedLines(entry, property, text, nested, final = false) {
        const overflowKey = `${property}Overflow`;
        const pendingCRKey = `${property}PendingCR`;

        let buffer = entry[property] || "";
        let overflow = Boolean(entry[overflowKey]);
        let pendingCR = Boolean(entry[pendingCRKey]);

        function appendLiteral(value) {
            const target = nested ? entry.activeNestedSection : entry.activeShellChild || entry.activeShellSection;
            addSectionText(target, value);

            if (!nested) recordShellPart(entry, value);
        }

        function appendPart(part) {
            if (!part) return;

            if (overflow) {
                appendLiteral(part);
                return;
            }

            if (buffer.length + part.length > MAX_HEADING_CHARS) {
                // Oversized lines cannot be headings. Count their
                // original content incrementally without retaining it.
                overflow = true;
                appendLiteral(buffer);
                appendLiteral(part);
                buffer = "";
            } else {
                buffer += part;
            }
        }

        function endLine(ending) {
            if (overflow) {
                appendLiteral(ending);
            } else {
                processLine(entry, buffer, ending, nested);

                // processLine has already activated any newly detected
                // heading, so its physical text belongs to that section.
                if (!nested) recordShellPart(entry, buffer + ending);
            }

            buffer = "";
            overflow = false;
        }

        let start = 0;

        if (pendingCR && (text.length || final)) {
            pendingCR = false;

            if (text[0] === "\n") {
                endLine("\r\n");
                start = 1;
            } else {
                endLine("\r");
            }
        }

        const breaks = /[\r\n]/g;
        breaks.lastIndex = start;

        let match;

        while ((match = breaks.exec(text)) !== null) {
            const position = match.index;

            appendPart(text.slice(start, position));

            if (match[0] === "\r") {
                if (!final && position + 1 === text.length) {
                    pendingCR = true;
                    start = text.length;
                    break;
                }

                if (text[position + 1] === "\n") {
                    endLine("\r\n");
                    breaks.lastIndex = position + 2;
                } else {
                    endLine("\r");
                }
            } else {
                endLine("\n");
            }

            start = breaks.lastIndex;
        }

        appendPart(text.slice(start));

        if (final && (buffer.length || overflow)) {
            endLine("");
        }

        entry[property] = buffer;
        entry[overflowKey] = overflow;
        entry[pendingCRKey] = pendingCR;
    }

    function flushLineBuffer(entry, property, nested) {
        feedLines(entry, property, "", nested, true);
    }

    function closeAgentTool(entry, status) {
        flushLineBuffer(entry, "nestedLineBuffer", true);
        closeShellSection(entry, true, status);
        const tool = entry.activeAgentTool;
        if (!tool) return;
        flushSectionStats(tool);
        if (tool.status !== "failed") tool.status = status;
        entry.activeAgentTool = null;
    }

    function closeAgentSection(entry, status) {
        closeAgentTool(entry, status);

        const section = entry.activeAgentSection;

        if (section) {
            flushSectionStats(section);

            if (section.status !== "failed") {
                section.status = status;
            }

            entry.activeAgentSection = null;
        }
    }

    function findSection(sections, id) {
        for (const section of sections) {
            if (section.id === id) return section;

            const child = findSection(section.children || [], id);
            if (child) return child;
        }

        return null;
    }

    function markCurrentFailed(entry, message) {
        if (entry.mode === "shell") {
            for (const section of [entry.activeShellChild, entry.activeShellSection]) {
                if (!section) continue;

                section.status = "failed";
                section.error = message || "PowerShell error";
            }

            return;
        }

        for (const section of [entry.activeNestedSection, entry.activeAgentTool, entry.activeAgentSection]) {
            if (!section) continue;
            section.status = "failed";
            section.error = message || "Tool error";
        }
    }

    function inspectRawLine(entry, line) {
        // Hotfix output can contain arbitrary Agent source, including
        // literal PowerShell error records. Only structured lifecycle
        // events determine the outcome of Hotfix tools.
        if (entry.mode === "hotfix" || !line.trim()) return;

        try {
            const record = JSON.parse(line);
            const type = String(record.type || "");
            const value = record.value || {};

            const errorId = String(value.FullyQualifiedErrorId || "");
            // Native stderr alone is not a failure; the child exit code decides.
            const isNative = /NativeCommandError/i.test(errorId);
            if (type === "error" || (/ErrorRecord/i.test(type) && !isNative)) {
                const message = record.message || value.Exception?.Message || value.TargetObject || value.ToString?.() || "PowerShell error";
                markCurrentFailed(entry, String(message));
            }
        } catch {}
    }

    function feedRaw(entry, text) {
        const parts = (entry.rawLineBuffer + text).split(/\r\n|\r|\n/);
        entry.rawLineBuffer = parts.pop() || "";

        for (const line of parts) {
            inspectRawLine(entry, line);
        }
    }

    function getLineCount(stats) {
        return stats.lines + Number(Boolean(stats._hasPartialLine));
    }

    function hasFailed(sections) {
        return sections.some(section =>
            section.status === "failed" || hasFailed(section.children || [])
        );
    }

    function statusIcon(status) {
        switch (status) {
            case "done": return "✓";
            case "failed": return "✕";
            case "running": return "●";
            case "interrupted": return "■";
            case "skipped": return "–";
            default: return "○";
        }
    }

    const TEST_FRAMEWORK_NAMES = Object.freeze({
        node: "Node.js",
        tap: "TAP",
        jest: "Jest",
        vitest: "Vitest",
        pytest: "pytest",
        maven: "Maven",
        gradle: "Gradle",
        dotnet: ".NET"
    });

    const TEST_COUNT_FIELDS = Object.freeze([
        "passed", "failed", "skipped", "cancelled",
        "pending", "errors", "total", "suites"
    ]);

    function formatTestDuration(durationMs) {
        if (!Number.isFinite(durationMs) || durationMs < 0) return null;

        if (durationMs < 1000) {
            return `${Number(durationMs.toFixed(2))} ms`;
        }

        return `${Number((durationMs / 1000).toFixed(2))} s`;
    }

    function knownTestCount(value) {
        return Number.isSafeInteger(value) && value >= 0;
    }

    function appendTestResults(parent, capture, originId, originTitle, entry = null) {
        if (!capture) return;

        for (const result of capture.results ?? []) {
            const summary = document.createElement(entry ? "button" : "div");
            summary.className = "history-test-summary";

            if (entry) {
                configureNavigation(summary, entry, originId, `tests from ${originTitle}`);
            }
            summary.dataset.outcome = ["passed", "failed"].includes(result.outcome)
                ? result.outcome : "unknown";
            summary.dataset.completion = result.completion === "complete"
                ? "complete" : "incomplete";
            summary.dataset.testOrigin = String(originId);

            const framework = TEST_FRAMEWORK_NAMES[result.framework] ?? result.framework ?? "Tests";
            const heading = `${framework}${result.format ? ` · ${result.format}` : ""}`;
            const duration = formatTestDuration(result.durationMs);

            const header = document.createElement("div");
            header.className = "history-test-header";

            const title = document.createElement("span");
            title.className = "history-test-title";
            title.textContent = heading;

            header.append(title);

            if (duration !== null) {
                const time = document.createElement("span");
                time.className = "history-test-duration";
                time.textContent = duration;
                header.append(time);
            }

            const counts = document.createElement("div");
            counts.className = "history-test-counts";

            const details = [
                heading,
                `Execution: ${originTitle}`,
                `Completion: ${result.completion ?? "unknown"}`,
                `Outcome: ${result.outcome ?? "unknown"}`
            ];

            function appendCount(name, value, kind = name) {
                const metric = document.createElement("span");
                metric.className = "history-test-count";
                metric.dataset.kind = kind;
                metric.textContent = `${value.toLocaleString()} ${name}`;
                counts.append(metric);
            }

            for (const field of TEST_COUNT_FIELDS) {
                const value = result[field];

                details.push(`${field}: ${knownTestCount(value) ? value.toLocaleString() : "unknown"}`);

                if (!knownTestCount(value)) continue;

                // Always show known primary outcomes. Hide less useful zeroes
                // while retaining every available metric in the tooltip.
                if (field === "passed" || field === "failed" || field === "skipped"
                    || field === "total" || value > 0) {
                    appendCount(field, value);
                }
            }

            for (const [name, value] of Object.entries(result.otherCounts ?? {})) {
                if (!knownTestCount(value)) continue;

                details.push(`${name}: ${value.toLocaleString()}`);

                if (value > 0) appendCount(name, value, "other");
            }

            if (result.completion !== "complete") {
                const incomplete = document.createElement("span");
                incomplete.className = "history-test-incomplete";
                incomplete.textContent = "Incomplete";
                counts.append(incomplete);
            }

            if (!counts.children.length) {
                const unknown = document.createElement("span");
                unknown.className = "history-test-unknown";
                unknown.textContent = "Counts unavailable";
                counts.append(unknown);
            }

            details.push(`Duration: ${duration ?? "unknown"}`);

            if (result.termination) {
                details.push(`Termination: ${result.termination}`);
            }

            summary.title = details.join("\n");
            summary.append(header, counts);

            parent.append(summary);
        }

        if (capture.error || capture.droppedResults > 0) {
            const warning = document.createElement("div");
            warning.className = "history-test-warning";
            warning.dataset.testOrigin = String(originId);

            const messages = [];

            if (capture.error) {
                messages.push(`Test detection unavailable: ${capture.error}`);
            }

            if (capture.droppedResults > 0) {
                messages.push(`${capture.droppedResults} additional test summaries omitted`);
            }

            warning.textContent = messages.join(" · ");
            warning.title = warning.textContent;

            parent.append(warning);
        }
    }

    function indentHistoryRow(element, depth) {
        if (depth > 0) {
            element.style.marginInlineStart = `${depth * 12}px`;
        }
    }

    function appendSection(parent, section, depth = 0, entry = null) {
        const navigable = ["agent", "shell", "hotfix"].includes(entry?.mode);

        const row = document.createElement(navigable ? "button" : "div");
        row.className = `history-section-row status-${section.status}`;

        if (navigable) {
            configureNavigation(row, entry, section.id, section.title);
        }

        indentHistoryRow(row, depth);

        const icon = document.createElement("span");
        icon.className = "history-section-icon";
        icon.textContent = section.kind === "loop" ? "☰" : statusIcon(section.status);

        const title = document.createElement("span");
        title.className = "history-section-title";
        title.textContent = section.title;
        title.title = section.title;

        const stats = document.createElement("span");
        stats.className = "history-section-stats";
        stats.textContent = `${section.lines.toLocaleString()} lines · ${section.chars.toLocaleString()} chars`;
        stats.title = stats.textContent;

        row.append(icon, title, stats);
        parent.append(row);

        if (section.rootTransition) {
            const transition = section.rootTransition;
            const detail = document.createElement("div");

            detail.className = "history-root-transition";
            detail.textContent = `From: ${transition.previousRoot}\nTo: ${transition.root}`;
            detail.title = detail.textContent;

            indentHistoryRow(detail, depth);
            parent.append(detail);
        }

        // Summaries are siblings of section rows, not their indented children.
        appendTestResults(parent, section.testResults, section.id, section.title,
            navigable ? entry : null);

        if (entry?.mode === "agent") {
            appendInteractionTranscripts(parent, entry, section, depth);
        }

        const outputStats = section.outputStats;

        if (outputStats && (outputStats.omittedChars || outputStats.truncatedLines)) {
            const limits = document.createElement("div");
            limits.className = "history-summary history-section-output-limits";

            const details = [];

            if (outputStats.omittedChars) {
                details.push(`Budget omitted: ${outputStats.omittedChars.toLocaleString()} chars`);
            }

            if (outputStats.truncatedLines) {
                details.push(`Lines truncated: ${outputStats.truncatedLines.toLocaleString()}`);
                details.push(`Line omission: ${outputStats.truncatedChars.toLocaleString()} chars`);
            }

            if (outputStats.compactLines) {
                details.push(`Compact truncations: ${outputStats.compactLines.toLocaleString()}`);
            }

            limits.textContent = `Output limited · ${details.join(" · ")}`;
            limits.title = limits.textContent;

            indentHistoryRow(limits, depth);
            parent.append(limits);
        }

        if (section.error) {
            const error = document.createElement("div");
            error.className = "history-section-error";
            error.textContent = section.error;
            error.title = section.error;

            indentHistoryRow(error, depth);
            parent.append(error);
        }

        for (const child of section.children ?? []) {
            appendSection(parent, child, depth + 1, entry);
        }
    }

    let transcriptViewer = null;

    function showInteractionTranscript(entry, session, origin = null) {
        if (!entries.includes(entry) || entry.status === "running") return;
        if (!entry.interactionArchive?.sessions.includes(session)) return;

        transcriptViewer?.dialog.close();

        const dialog = document.createElement("dialog");
        dialog.className = "history-transcript-viewer";
        dialog.setAttribute("aria-label", "Historical interaction transcript");

        const header = document.createElement("div");
        header.className = "history-transcript-header";

        const title = document.createElement("strong");
        title.className = "history-transcript-title";
        title.textContent = "Interaction transcript · Read-only";

        const close = document.createElement("button");
        close.type = "button";
        close.textContent = "Close";
        close.addEventListener("click", () => dialog.close());

        header.append(title, close);

        const identity = document.createElement("div");
        identity.className = "history-transcript-identity";
        identity.textContent = [
            origin?.title ?? `${entry.workspaceLabel} execution`,
            `Status: ${origin?.status ?? entry.status}`,
            `Root: ${session.identity.cwd}`,
            new Date(entry.startedAt).toLocaleString()
        ].join("\n");

        const notice = document.createElement("div");
        notice.className = "history-transcript-notice";
        notice.textContent = session.omittedChars > 0
            ? `${session.omittedChars.toLocaleString()} earlier transcript characters omitted.`
            : "Recorded interaction · Independent of the section output budget.";

        const output = document.createElement("pre");
        output.className = "history-transcript-output";
        output.tabIndex = 0;
        output.textContent = session.transcript;

        const actions = document.createElement("div");
        actions.className = "history-transcript-actions";

        const copy = document.createElement("button");
        copy.type = "button";
        copy.textContent = "Copy transcript";
        copy.disabled = !session.transcript.length;

        copy.addEventListener("click", async () => {
            try {
                await window.copyTerminal.copy(session.transcript);
                copy.textContent = "Copied";
            } catch {
                copy.textContent = "Copy failed";
            }
        });

        actions.append(copy);
        dialog.append(header, identity, notice, output, actions);

        dialog.addEventListener("keydown", event => {
            if (event.key === "Escape") {
                event.preventDefault();
                dialog.close();
            }
        });

        dialog.addEventListener("close", () => {
            if (transcriptViewer?.dialog === dialog) transcriptViewer = null;
            dialog.remove();
        });

        document.body.append(dialog);

        transcriptViewer = { dialog, entry };

        // This is a separate read-only viewer, not the live terminal.
        // Do not change execution mode, selected root or input ownership.
        dialog.show();
    }

    function appendInteractionTranscripts(parent, entry, origin = null, depth = 0) {
        if (!entry?.interactionArchive || entry.status === "running") return;

        const sessions = entry.interactionArchive.sessions.filter(session =>
            entry.mode === "shell"
                ? origin === null
                : origin !== null && session.identity.toolId === origin.id);

        for (const session of sessions) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "history-transcript-button";
            button.dataset.historyTranscript = session.id;
            button.dataset.historyTranscriptOrigin = origin?.id ?? "shell";

            const length = session.transcript.length.toLocaleString();
            button.textContent = `Transcript · ${length} chars${session.omittedChars ? " · truncated" : ""}`;
            button.title = "View recorded interaction without loading the run.";

            indentHistoryRow(button, depth);

            button.addEventListener("click", () => {
                showInteractionTranscript(entry, session, origin);
            });

            parent.append(button);
        }
    }

    function render() {
        if (transcriptViewer && !entries.includes(transcriptViewer.entry)) {
            transcriptViewer.dialog.close();
        }

        list.replaceChildren();

        if (!entries.length) {
            const empty = document.createElement("div");
            empty.className = "history-empty";
            empty.textContent = "No runs yet.";
            list.append(empty);
            return;
        }

        for (const entry of entries) {
            const item = document.createElement("div");
            item.className = "history-entry";
            item.dataset.historyId = String(entry.id);
            item.dataset.duplicateMatch = String(duplicateHighlights.has(entry.id));

            const header = document.createElement("div");
            header.className = "history-entry-header";
            header.dataset.state = entry.status;

            const toggle = document.createElement("button");
            toggle.className = "history-toggle";
            toggle.dataset.historyToggle = String(entry.id);
            toggle.textContent = `${entry.mode === "hotfix" ? "Hotfix" : entry.mode === "agent" ? "Agent" : entry.workspaceLabel} · ${new Date(entry.startedAt).toLocaleString()} · ${entry.status} · ${entry.expanded ? "Hide" : "Show"}`;

            toggle.title = toggle.textContent;

            const load = document.createElement("button");
            load.className = "history-load";
            load.dataset.historyLoad = String(entry.id);
            load.textContent = "Load";

            header.append(toggle, load);
            item.append(header);

            if (entry.expanded) {
                const details = document.createElement("div");
                details.className = "history-details";

                if (entry.mode === "hotfix") {
                    const publication = document.createElement("div");
                    publication.className = "history-summary history-hotfix-publication";

                    if (entry.hotfixPublication) {
                        const result = entry.hotfixPublication;

                        publication.dataset.state = result.status;
                        publication.textContent = `Execution: ${result.executionOk ? "successful" : "unsuccessful"} · Publication: ${result.status}`;
                        publication.title = result.error || publication.textContent;

                        const validation = result.agentValidation;

                        if (validation) {
                            publication.dataset.validation = validation.status;
                            publication.textContent += ` · Agent validation: ${validation.status}`;

                            if (validation.status === "unavailable") {
                                publication.title += `\nValidation unavailable: ${validation.error}`;
                            } else {
                                publication.title += `\nAgent errors: ${validation.errors}`;
                                publication.title += `\nAgent warnings: ${validation.warnings}`;

                                if (validation.invalidated) {
                                    publication.title += "\nAgent remains explicitly invalidated.";
                                }

                                if (validation.omitted) {
                                    publication.title += `\nAdditional diagnostics: ${validation.omitted}`;
                                }
                            }
                        }
                    } else {
                        publication.dataset.state = entry.status;
                        publication.textContent = entry.status === "running"
                            ? "Agent document correction in progress"
                            : "Publication status unavailable";
                    }

                    details.append(publication);
                }

                if (entry.initialRoot) {
                    const roots = document.createElement("div");

                    roots.className = "history-summary history-root-summary";

                    roots.textContent = entry.rootTransitions.length
                        ? `Initial root: ${entry.initialRoot}\nFinal root: ${entry.finalRoot}\nRoot switches: ${entry.rootTransitions.length}`
                        : `Root: ${entry.initialRoot}`;

                    roots.title = roots.textContent;

                    details.append(roots);
                }

                if (entry.sections.length) {
                    const sectionList = document.createElement("div");
                    sectionList.className = "history-section-list";

                    for (const section of entry.sections) {
                        appendSection(sectionList, section, 0, entry);
                    }

                    details.append(sectionList);
                } else {
                    const empty = document.createElement("div");
                    empty.className = "history-empty";
                    empty.textContent = "No sections detected.";
                    details.append(empty);
                }

                if (entry.mode === "shell") {
                    appendTestResults(details, entry.testResults, entry.shellNavigation.id,
                        `${entry.workspaceLabel} execution`, entry);

                    appendInteractionTranscripts(details, entry);
                }

                if (entry.interactionArchive?.omittedSessions > 0) {
                    const omitted = document.createElement("div");
                    omitted.className = "history-summary history-transcript-omission";
                    omitted.textContent = `${entry.interactionArchive.omittedSessions.toLocaleString()} interaction transcripts omitted`;
                    details.append(omitted);
                }

                const summary = document.createElement(entry.mode === "shell" ? "button" : "div");
                summary.className = "history-summary";

                if (entry.mode === "shell") {
                    configureNavigation(summary, entry, entry.shellNavigation.id,
                        `whole ${entry.workspaceLabel} execution`);
                }
                summary.textContent = `${getLineCount(entry.rawTotals).toLocaleString()} raw lines · ${entry.rawTotals.chars.toLocaleString()} raw chars`;

                summary.title = `${summary.textContent} (before output transformations)`;
                details.append(summary);
                item.append(details);
            }

            list.append(item);
        }

        if (current) list.scrollTop = list.scrollHeight;
    }

    function setDuplicateHighlights(ids = []) {
        const retainedIds = new Set(entries.map(entry => entry.id));

        duplicateHighlights = new Set(ids.filter(id => retainedIds.has(id)));

        render();
    }

    function scrollToDuplicate(id) {
        if (!duplicateHighlights.has(id)) return false;

        const item = list.querySelector?.(`[data-history-id="${id}"]`);

        if (!item) return false;

        item.scrollIntoView?.({ block: "nearest", inline: "nearest" });

        return true;
    }

    function findDuplicates({ mode, source, hotfixTargetSource = null }) {
        if (!["shell", "agent", "hotfix"].includes(mode) || typeof source !== "string" || !source.length) {
            return [];
        }

        if (mode === "hotfix" && typeof hotfixTargetSource !== "string") {
            return [];
        }

        // Match the exact source sent to the execution backend. Do not
        // normalize whitespace, line endings, paths or rendering modes.
        return entries
            .filter(entry => entry.mode === mode
                && entry.status !== "running"
                && entry.effectiveSource === source
                && (mode !== "hotfix" || entry.hotfixTargetSource === hotfixTargetSource))
            .map(entry => ({
                id: entry.id,
                mode: entry.mode,
                startedAt: entry.startedAt,
                status: entry.status,
                cwd: entry.cwd,
                code: entry.code,
                signal: entry.signal
            }))
            .reverse();
    }

    function start({ mode, input, outputView, inputSource, outputSource, inputView = "raw", selectedModule = null, effectiveSource = null, cwd = null, hotfixTargetSource = null, runtimeProfile = null }) {
        outputOwners.clear();
        selectedNavigation = null;

        const entry = {
            id: nextId++,
            mode,
            workspaceLabel: runtimeProfile?.workspaceLabel ?? "Shell",
            input: clone(input),
            inputSource: clone(inputSource),
            effectiveSource: typeof effectiveSource === "string" ? effectiveSource : null,
            ...(mode === "hotfix" ? {
                hotfixTargetSource: typeof hotfixTargetSource === "string" ? hotfixTargetSource : null
            } : {}),
            cwd: typeof cwd === "string" ? cwd : null,
            initialRoot: typeof cwd === "string" ? cwd : null,
            finalRoot: typeof cwd === "string" ? cwd : null,
            rootTransitions: [],
            inputView: (mode === "agent" || mode === "hotfix") &&
                ["tools", "grid"].includes(inputView) ? inputView : "raw",
            selectedModule: (mode === "agent" || mode === "hotfix") &&
                Number.isInteger(selectedModule) && selectedModule >= 0
                ? selectedModule : null,
            outputSource: clone(outputSource),
            rawOutput: "",
            processedOutput: "",
            rawOutputSpans: [],
            processedOutputSpans: [],
            rawTotals: { lines: 0, chars: 0, _hasPartialLine: false, _pendingCR: false },
            outputView: outputView || "processed",
            startedAt: Date.now(),
            status: "running",
            sections: [],
            expanded: true,
            activeShellSection: null,
            activeShellChild: null,
            activeShellPlan: null,
            shellPlan: [],
            shellPlanIndex: 0,
            activeAgentSection: null,
            activeAgentTool: null,
            activeNestedSection: null,
            shellLineBuffer: "",
            nestedLineBuffer: "",
            rawLineBuffer: ""
        };

        if (mode === "shell") {
            // PowerShell source planning is interpreter-specific.
            // Actual output headings remain available on every platform.
            entry.shellPlan = runtimeProfile?.name === "powershell"
                ? planShellSections(input) : [];
            entry.sections = entry.shellPlan.map(plan => plan.section);

            entry.shellNavigation = {
                id: `shell-${entry.id}`,
                title: `${entry.workspaceLabel} execution`,
                kind: "shell-run",
                status: "running",
                children: [],
                rawOutputRanges: [],
                processedOutputRanges: []
            };

            entry.shellNavigationCursor = null;
            entry.shellNavigationEnd = null;
        }

        if (["agent", "hotfix"].includes(mode) && Array.isArray(input)) {
            const identity = window.AgentExecutionIdentity;
            let parent = null;

            for (const invocation of identity.enumerate(entry.input)) {
                const { kind, id, module, moduleIndex, implicit } = invocation;

                if (kind === "section") {
                    const title = implicit ? "Default section"
                        : module.args?.title?.trim() || "(untitled)";

                    parent = createSection(id, title);
                    parent.moduleIndex = moduleIndex;
                    parent.inputRange = identity.getInputRange(invocation, entry.effectiveSource);

                    registerOutputOwner(parent);
                    entry.sections.push(parent);

                    continue;
                }

                if (kind === "unknown") continue;

                const detail = module.args?.path ||
                    (["git", "exec", "echo", "pwsh", "bash"].includes(module.type) ? module.value : "") ||
                    (module.type === "help" ? module.args?.tool : "");

                // Preserve stable invocation IDs and original source.
                // Only the human-readable History label is shortened.
                const originalDetail = String(detail ?? "");
                const preview = originalDetail.slice(0, 512).replace(/\s+/g, " ").trim();
                const characters = Array.from(preview);
                const shortened = characters.length > 120 || originalDetail.length > 512;
                const visibleDetail = characters.slice(0, 120).join("") + (shortened ? "…" : "");

                const tool = createSection(id, `${window.AgentProtocol.INVOCATION_PREFIX}${module.type}${visibleDetail ? ` ${visibleDetail}` : ""}`);

                tool.kind = "tool";
                tool.moduleIndex = moduleIndex;
                tool.inputRange = identity.getInputRange(invocation, entry.effectiveSource);

                registerOutputOwner(parent, tool);
                parent.children.push(tool);
            }
        }

        for (const existing of entries) existing.expanded = false;

        entries.push(entry);
        if (entries.length > 5) entries.shift();

        current = entry;
        render();

        return entry.id;
    }

    function setFileRegistration(registration) {
        if (!current || current.mode !== "agent") return false;

        current.fileRegistration = null;

        if (!registration || typeof registration.id !== "string" || !registration.id
            || typeof registration.name !== "string" || !registration.name
            || typeof registration.path !== "string" || !registration.path
            || !Number.isSafeInteger(registration.size) || registration.size < 0
            || typeof registration.sha256 !== "string"
            || !/^[a-f0-9]{64}$/i.test(registration.sha256)) {
            return false;
        }

        // History retains display metadata only. File identity, ownership
        // and copying authorization remain in the main process.
        current.fileRegistration = Object.freeze({
            id: registration.id,
            name: registration.name,
            path: registration.path,
            size: registration.size,
            sha256: registration.sha256
        });

        return true;
    }

    function getFileRegistration(entryId) {
        const entry = entries.find(item => item.id === entryId);

        if (!entry || entry.mode !== "agent" || entry.status === "running") {
            return null;
        }

        return entry.fileRegistration ?? null;
    }

    function completedOutput(entryId, raw, processed) {
        const entry = entries.find(item => item.id === entryId);
        return entry && entry !== current && entry.status !== "running"
            && entry.rawOutput === raw && entry.processedOutput === processed ? entry : null;
    }

    function getReminderReport(entryId, raw, processed) {
        const entry = completedOutput(entryId, raw, processed);
        return entry?.reminderReport ?? null;
    }

    function getReminderSelection(entryId, raw, processed) {
        const entry = completedOutput(entryId, raw, processed);
        if (!entry?.reminderReport) return null;
        return Object.freeze({
            report: entry.reminderReport,
            excludedIds: entry.excludedReminderIds ?? Object.freeze([])
        });
    }

    function setReminderIncluded(entryId, raw, processed, id, included) {
        const entry = completedOutput(entryId, raw, processed);
        if (typeof included !== "boolean" || !entry?.reminderReport?.entries.some(row => row.id === id)) return false;

        const excluded = new Set(entry.excludedReminderIds ?? []);
        if (included) excluded.delete(id);
        else excluded.add(id);
        entry.excludedReminderIds = Object.freeze(entry.reminderReport.entries.filter(row => excluded.has(row.id)).map(row => row.id));
        return true;
    }

    function getSkillAttachments(entryId, raw, processed) {
        const entry = completedOutput(entryId, raw, processed);
        return entry ? entry.skillAttachments ?? Object.freeze([]) : null;
    }

    function setSkillAttachments(entryId, raw, processed, attachments) {
        const entry = completedOutput(entryId, raw, processed);
        if (!entry) return false;
        entry.skillAttachments = window.SkillAttachments.snapshot(attachments);
        return true;
    }

    function appendOutput(text, stream = "ui", processedText = text, metadata = null) {
        if (!current || (!text && !processedText)) return;

        if (stream === "diagnostic") {
            if (text) feedRaw(current, text);
        } else {
            if (metadata !== null) {
                window.OutputModel.appendMetadata(current, text, processedText, metadata);

                recordOwnedOutput(current, text, processedText, metadata.outputOwner);
                recordFooterNavigation(current, text, processedText, metadata);
            }

            if (current.mode === "shell") {
                prepareShellOutput(current, text, processedText, stream);
            }

            current.rawOutput += text;
            current.processedOutput += processedText;

            addSectionText(current.rawTotals, text);

            // Only original human-readable output contributes to history
            // statistics or output-driven heading detection.
            if (text) {
                if (stream === "processed") {
                    if (current.mode === "shell") {
                        feedLines(current, "shellLineBuffer", text, false);
                    } else {
                        addSectionText(current.activeAgentSection, text);
                        addSectionText(current.activeAgentTool, text);
                        feedLines(current, "nestedLineBuffer", text, true);
                    }
                } else if (stream === "agent" && ["agent", "hotfix"].includes(current.mode)) {
                    addSectionText(current.activeAgentSection, text);
                    addSectionText(current.activeAgentTool, text);
                }
            }
        }

        render();
    }

    function handleEvent(metadata) {
        if (!current || !metadata?.event) return;

        const event = metadata.event;

        if (event === "section-start") {
            if (current.activeAgentSection && current.activeAgentSection.id !== metadata.sectionId) {
                closeAgentSection(current, "done");
            }

            let section = findSection(current.sections, metadata.sectionId);

            if (!section) {
                section = createSection(metadata.sectionId || `agent-${nextId++}`, metadata.title || "(untitled)");
                registerOutputOwner(section);
                current.sections.push(section);
            }

            section.status = "running";
            current.activeAgentSection = section;
            current.activeNestedSection = null;
            current.nestedLineBuffer = "";
        } else if (event === "tool-start") {
            const tool = findSection(current.sections, metadata.toolId);
            if (tool) { tool.status = "running"; current.activeAgentTool = tool; }
        } else if (event === "root-changed") {
            const tool = current.activeAgentTool;

            if (current.mode !== "agent" || !tool
                || tool.id !== metadata.toolId
                || current.activeAgentSection?.id !== metadata.sectionId
                || current.input?.[tool.moduleIndex]?.type !== "switch-root"
                || tool.rootTransition
                || typeof metadata.previousRoot !== "string"
                || typeof metadata.root !== "string"
                || !metadata.previousRoot.length || !metadata.root.length) {
                return;
            }

            if (current.rootTransitions.length && current.finalRoot !== metadata.previousRoot) {
                return;
            }

            // The first transition supplies the actual backend root,
            // including normalization performed when the run started.
            if (!current.rootTransitions.length) {
                current.initialRoot = metadata.previousRoot;
            }

            const transition = {
                sectionId: metadata.sectionId,
                toolId: metadata.toolId,
                previousRoot: metadata.previousRoot,
                root: metadata.root
            };

            current.rootTransitions.push(transition);
            current.finalRoot = transition.root;
            tool.rootTransition = { ...transition };
        } else if (event === "tool-end") {
            if (current.rawLineBuffer) { inspectRawLine(current, current.rawLineBuffer); current.rawLineBuffer = ""; }
            const tool = findSection(current.sections, metadata.toolId);
            const status = metadata.status || "done";
            if (current.activeAgentTool?.id === metadata.toolId) closeAgentTool(current, status);

            if (tool) {
                tool.status = status;
                if (metadata.error) tool.error = metadata.error;
                if (metadata.testResults) tool.testResults = clone(metadata.testResults);
            }
        } else if (event === "section-failed") {
            const section = findSection(current.sections, metadata.sectionId);

            if (section) {
                section.status = "failed";
                section.error = metadata.error || "Tool failed";
            }

            if (current.activeAgentSection?.id === metadata.sectionId) {
                current.activeAgentSection.status = "failed";
            }
        } else if (event === "section-end") {
            const section = findSection(current.sections, metadata.sectionId);

            const status = metadata.status || "done";

            if (current.activeAgentSection?.id === metadata.sectionId) {
                closeAgentSection(current, status);
            }

            if (section) {
                section.status = status;

                if (metadata.outputStats) {
                    section.outputStats = clone(metadata.outputStats);
                }
            }
        }

        render();
    }

    function retainInteractionArchive(entry, archive) {
        const sessions = [];
        const seen = new Set();

        const supplied = Array.isArray(archive?.sessions) ? archive.sessions : [];
        let omittedSessions = knownTestCount(archive?.omittedSessions) ? archive.omittedSessions : 0;

        omittedSessions += Math.max(0, supplied.length - 16);

        for (const session of supplied.slice(-16)) {
            const identity = session?.identity;

            if (!session || session.mode !== entry.mode ||
                typeof session.id !== "string" || !session.id ||
                seen.has(session.id) ||
                typeof session.transcript !== "string" ||
                session.transcript.length > 65536 ||
                !knownTestCount(session.omittedChars) ||
                !identity || typeof identity.cwd !== "string") {
                omittedSessions++;
                continue;
            }

            if (entry.mode === "agent") {
                const section = entry.sections.find(item => item.id === identity.sectionId);
                const tool = section?.children.find(item => item.id === identity.toolId);

                if (!tool || !["pwsh", "exec", "bash"].includes(identity.toolName) ||
                    entry.input?.[tool.moduleIndex]?.type !== identity.toolName) {
                    omittedSessions++;
                    continue;
                }
            } else if (identity.toolName !== "shell") {
                omittedSessions++;
                continue;
            }

            seen.add(session.id);

            // Explicitly copy transcript data only. Even a malformed
            // archive must not introduce live process state into History.
            sessions.push({
                id: session.id,
                mode: session.mode,
                identity: {
                    sectionId: identity.sectionId ?? null,
                    toolId: identity.toolId ?? null,
                    toolName: identity.toolName,
                    cwd: identity.cwd
                },
                transcript: session.transcript,
                omittedChars: session.omittedChars,
                terminationRequested: session.terminationRequested === true
            });
        }

        return { sessions, omittedSessions };
    }

    function finish({ code, signal, testResults, interactionArchive, hotfixPublication, reminderReport }) {
        if (!current) return;

        const entry = current;

        entry.interactionArchive = retainInteractionArchive(entry, interactionArchive);

        if (entry.mode === "agent" && reminderReport) {
            try {
                entry.reminderReport = window.ReminderContext.snapshot(reminderReport);
            } catch {
                // Malformed advisory context must not prevent History
                // from finalizing an otherwise valid execution.
            }
        }

        entry.code = code;
        entry.signal = signal;

        if (entry.mode === "hotfix" && hotfixPublication) {
            entry.hotfixPublication = clone(hotfixPublication);
        }

        if (entry.mode === "shell" && testResults) {
            entry.testResults = clone(testResults);
        }

        if (entry.rawLineBuffer) {
            inspectRawLine(entry, entry.rawLineBuffer);
            entry.rawLineBuffer = "";
        }

        const interrupted = isInterruptedSignal(signal);

        if (entry.mode === "shell") {
            flushLineBuffer(entry, "shellLineBuffer", false);
            closeActiveShell(entry, interrupted ? "interrupted" : code === 0 ? "done" : "failed");
        } else {
            closeAgentSection(entry, interrupted ? "interrupted" : code !== 0 ? "failed" : "done");
        }

        if (signal === "stopped") {
            entry.status = "stopped";
        } else if (isTimeoutSignal(signal)) {
            entry.status = "timed out";
        } else if (code === 0 && !hasFailed(entry.sections)) {
            entry.status = "done";
        } else {
            entry.status = "failed";
        }

        if (entry.shellNavigation) {
            entry.shellNavigation.status = entry.status;
            entry.shellNavigationCursor = null;
            entry.shellNavigationEnd = null;
        }

        current = null;
        outputOwners.clear();
        render();
    }

    list.addEventListener("click", event => {
        const loadButton = event.target.closest("[data-history-load]");

        if (loadButton) {
            const entry = entries.find(item => item.id === Number(loadButton.dataset.historyLoad));
            if (entry && onLoad) onLoad(clone(entry));
            return;
        }

        const toggleButton = event.target.closest("[data-history-toggle]");

        if (toggleButton) {
            const entry = entries.find(item => item.id === Number(toggleButton.dataset.historyToggle));
            if (entry) {
                entry.expanded = !entry.expanded;
                render();
            }

            return;
        }

        const navigationButton = event.target.closest("[data-history-navigate]");

        if (!navigationButton || !onNavigate) return;

        const entryId = Number(navigationButton.dataset.historyNavigate);
        const nodeId = navigationButton.dataset.historyNode;

        const entry = entries.find(item => item.id === entryId);

        if (!entry || !findNavigationNode(entry, nodeId)) return;

        const snapshot = clone(entry);
        const node = findNavigationNode(snapshot, nodeId);

        if (onNavigate(snapshot, node) !== true) return;

        selectedNavigation = { entryId, nodeId };

        updateNavigationSelection();

        // Avoid rebuilding the history DOM and removing keyboard focus
        // merely because an entry has been selected.
        navigationButton.dataset.navigationSelected = "true";
    });

    function findNavigationNode(entry, nodeId) {
        if (entry.shellNavigation?.id === nodeId) return entry.shellNavigation;

        return findSection(entry.sections, nodeId);
    }

    function getOutputTarget(entryId, nodeId, view, sourceLength) {
        if (!["raw", "processed"].includes(view)) return null;

        const entry = entries.find(item => item.id === entryId);

        if (!entry || entry[`${view}Output`].length !== sourceLength) {
            return null;
        }

        if (entry.mode === "shell") {
            return window.HistoryNavigation.resolveShellOutputTarget(
                entry, nodeId, view, sourceLength
            );
        }

        return window.HistoryNavigation.resolveOutputTarget(
            entry.sections, nodeId, view, sourceLength
        );
    }

    window.RunHistory = {
        setFileRegistration,
        getFileRegistration,
        getSkillAttachments,
        getReminderReport,
        getReminderSelection,
        setReminderIncluded,
        setSkillAttachments,
        getOutputTarget,
        init(callback, navigationCallback = null) {
            onLoad = callback;
            onNavigate = navigationCallback;
            render();
        },
        clearNavigation,
        start,
        appendOutput,
        handleEvent,
        finish,
        findDuplicates,
        setDuplicateHighlights,
        scrollToDuplicate,
        setOutputView(view) {
            if (current) current.outputView = view;
        }
    };

    render();
})();