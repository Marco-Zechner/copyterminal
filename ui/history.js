(() => {
    const list = document.getElementById("historyList");
    if (!list) return;

    const entries = [];
    let current = null;
    let nextId = 1;
    let onLoad = null;

    function clone(value) {
        return value == null ? value : JSON.parse(JSON.stringify(value));
    }

    function createSection(id, title, status = "pending") {
        return { id, title, status, lines: 0, chars: 0, children: [], error: null, _lineBuffer: "" };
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

        const parts = ((section._lineBuffer || "") + text).split(/\r\n|\r|\n/);
        section.lines += parts.length - 1;
        section._lineBuffer = parts.pop() || "";
    }

    function flushSectionStats(section) {
        if (!section) return;
        if (section._lineBuffer) section.lines++;
        section._lineBuffer = "";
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

    function feedLines(entry, property, text, nested) {
        const combined = (entry[property] || "") + text;
        const parts = combined.split(/(\r\n|\r|\n)/);

        let i = 0;

        while (i + 1 < parts.length) {
            processLine(entry, parts[i], parts[i + 1], nested);
            i += 2;
        }

        entry[property] = parts[i] || "";
    }

    function flushLineBuffer(entry, property, nested) {
        const remaining = entry[property] || "";
        entry[property] = "";

        if (remaining) {
            processLine(entry, remaining, "", nested);
        }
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
        if (!line.trim()) return;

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

    function countLines(text) {
        if (!text) return 0;

        const newlines = (text.match(/\r\n|\r|\n/g) || []).length;
        return newlines + (/(?:\r\n|\r|\n)$/.test(text) ? 0 : 1);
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

    function appendSection(parent, section) {
        const row = document.createElement("div");
        row.className = `history-section-row status-${section.status}`;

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

        if (section.error) {
            const error = document.createElement("div");
            error.className = "history-section-error";
            error.textContent = section.error;
            error.title = section.error;
            parent.append(error);
        }

        if (section.children?.length) {
            const children = document.createElement("div");
            children.className = "history-section-children";

            for (const child of section.children) {
                appendSection(children, child);
            }

            parent.append(children);
        }
    }

    function render() {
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

            const header = document.createElement("div");
            header.className = "history-entry-header";
            header.dataset.state = entry.status;

            const toggle = document.createElement("button");
            toggle.className = "history-toggle";
            toggle.dataset.historyToggle = String(entry.id);
            toggle.textContent = `${entry.mode === "agent" ? "Agent" : "Shell"} · ${new Date(entry.startedAt).toLocaleString()} · ${entry.status} · ${entry.expanded ? "Hide" : "Show"}`;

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

                if (entry.sections.length) {
                    const sectionList = document.createElement("div");
                    sectionList.className = "history-section-list";

                    for (const section of entry.sections) {
                        appendSection(sectionList, section);
                    }

                    details.append(sectionList);
                } else {
                    const empty = document.createElement("div");
                    empty.className = "history-empty";
                    empty.textContent = "No sections detected.";
                    details.append(empty);
                }

                const summary = document.createElement("div");
                summary.className = "history-summary";
                summary.textContent = `${countLines(entry.processedOutput).toLocaleString()} total lines · ${entry.processedOutput.length.toLocaleString()} total chars`;

                summary.title = summary.textContent;
                details.append(summary);
                item.append(details);
            }

            list.append(item);
        }

        if (current) list.scrollTop = list.scrollHeight;
    }

    function start({ mode, input, outputView, inputSource }) {
        const entry = {
            id: nextId++,
            mode,
            input: clone(input),
            inputSource: clone(inputSource),
            rawOutput: "",
            processedOutput: "",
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
            entry.shellPlan = planShellSections(input);
            entry.sections = entry.shellPlan.map(plan => plan.section);
        }

        if (mode === "agent" && Array.isArray(input)) {
            let sectionIndex = 0, toolIndex = 0;
            let parent = null;
            for (const module of input) {
                if (!module || module.type === "text") continue;

                if (module.type === "section") {
                    parent = createSection(`agent-section-${++sectionIndex}`, module.args?.title?.trim() || "(untitled)");
                    entry.sections.push(parent);
                    continue;
                }

                if (module.type === "unknown" && !String(module.value ?? "").trim()) continue;

                if (!parent) {
                    parent = createSection("agent-section-0", "Default section");
                    entry.sections.push(parent);
                }

                if (module.type === "unknown") continue;

                const detail = module.args?.path || (module.type === "git" ? module.value : "");
                const tool = createSection(`agent-tool-${++toolIndex}`, `${window.AgentProtocol.INVOCATION_PREFIX}${module.type}${detail ? ` ${detail}` : ""}`);

                tool.kind = "tool";
                parent.children.push(tool);
            }
        }

        for (const existing of entries) existing.expanded = false;

        entries.push(entry);
        if (entries.length > 5) entries.shift();

        current = entry;
        render();
    }

    function appendOutput(text, stream = "ui") {
        if (!current || !text) return;

        if (stream === "diagnostic") {
            feedRaw(current, text);
        } else {
            current.rawOutput += text;
            current.processedOutput += text;
            if (stream === "processed") {
                if (current.mode === "shell") feedLines(current, "shellLineBuffer", text, false);
                else {
                    addSectionText(current.activeAgentSection, text);
                    if (current.activeAgentTool) addSectionText(current.activeAgentTool, text);
                    feedLines(current, "nestedLineBuffer", text, true);
                }
            } else if (stream === "agent" && current.mode === "agent") {
                addSectionText(current.activeAgentSection, text);
                addSectionText(current.activeAgentTool, text);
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
                current.sections.push(section);
            }

            section.status = "running";
            current.activeAgentSection = section;
            current.activeNestedSection = null;
            current.nestedLineBuffer = "";
        } else if (event === "tool-start") {
            const tool = findSection(current.sections, metadata.toolId);
            if (tool) { tool.status = "running"; current.activeAgentTool = tool; }
        } else if (event === "tool-end") {
            if (current.rawLineBuffer) { inspectRawLine(current, current.rawLineBuffer); current.rawLineBuffer = ""; }
            const tool = findSection(current.sections, metadata.toolId);
            const status = metadata.status || "done";
            if (current.activeAgentTool?.id === metadata.toolId) closeAgentTool(current, status);

            if (tool) {
                tool.status = status;
                if (metadata.error) tool.error = metadata.error;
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

            if (section) section.status = status;
        }

        render();
    }

    function finish({ code, signal }) {
        if (!current) return;

        const entry = current;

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

        current = null;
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
        }
    });

    window.RunHistory = {
        init(callback) {
            onLoad = callback;
            render();
        },
        start,
        appendOutput,
        handleEvent,
        finish,
        setOutputView(view) {
            if (current) current.outputView = view;
        }
    };

    render();
})();