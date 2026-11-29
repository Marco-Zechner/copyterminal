(() => {
    const commonJS = typeof module !== "undefined" && module.exports;

    const EditorSource = commonJS ? require("./editor-source") : window.EditorSource;
    const HighlightProjection = commonJS ? require("./highlight-projection") : window.HighlightProjection;

    function validateSnapshot(entry, workspace) {
        if (workspace.busy) return "Wait for the current preparation to finish.";

        if (workspace.historyId !== entry.id || workspace.mode !== entry.mode) {
            return "Use Load on this history entry before navigating its results.";
        }

        if (typeof entry.effectiveSource !== "string"
            || workspace.source !== entry.effectiveSource) {
            return "Current input differs from this execution. Use Load to restore its snapshot.";
        }

        if (workspace.rawOutput !== entry.rawOutput
            || workspace.processedOutput !== entry.processedOutput) {
            return "Current output differs from this execution. Use Load to restore its snapshot.";
        }

        return null;
    }

    function validRange(range, length) {
        return range
            && Number.isSafeInteger(range.start)
            && Number.isSafeInteger(range.end)
            && range.start >= 0
            && range.end > range.start
            && range.end <= length;
    }

    function resolveInputTarget(node, sourceLength) {
        if (!node) return null;

        if (validRange(node.inputRange, sourceLength)) {
            return {
                moduleIndex: node.moduleIndex,
                range: { ...node.inputRange },
                fallback: false
            };
        }

        // An implicit Agent section has no physical directive.
        // Its first mapped child is the nearest meaningful source.
        if (node.id === "agent-section-0") {
            for (const child of node.children ?? []) {
                const target = resolveInputTarget(child, sourceLength);

                if (target) return { ...target, fallback: true };
            }
        }

        return null;
    }

    function resolveNavigationInput(entry, node, sourceLength) {
        if (!node) return null;

        if (entry.mode === "shell") {
            // A Shell script is one execution unit. Its detected
            // progress headings are not PowerShell AST identities.
            return sourceLength > 0 ? {
                moduleIndex: null,
                range: { start: 0, end: sourceLength },
                fallback: true
            } : null;
        }

        const direct = resolveInputTarget(node, sourceLength);

        if (direct) return direct;

        const path = findNodePath(entry.sections, node.id);

        if (!path) return null;

        for (const ancestor of path.slice(0, -1).reverse()) {
            if (ancestor.kind !== "tool") continue;

            const target = resolveInputTarget(ancestor, sourceLength);

            if (target) return { ...target, fallback: true };
        }

        return null;
    }

    function projectInputRange(parts, expectedSource, range) {
        const document = HighlightProjection.projectSources(parts);

        if (document.source !== expectedSource
            || !validRange(range, document.source.length)) {
            return null;
        }

        const selections = [];

        for (const key of ["prefix", "raw", "suffix"]) {
            const region = document.regions[key];

            const start = Math.max(range.start, region.sourceStart);
            const end = Math.min(range.end, region.sourceEnd);

            if (start >= end) continue;

            const source = parts[key] ?? "";

            // Use each independent textarea's normalized coordinates.
            // Synthetic separators are not selectable source characters.
            const localStart = start - region.sourceStart;
            const localEnd = end - region.sourceStart;

            selections.push({
                key,
                start: EditorSource.normalizeEditorText(source.slice(0, localStart)).length,
                end: EditorSource.normalizeEditorText(source.slice(0, localEnd)).length
            });
        }

        return selections;
    }

    function findNodePath(nodes, nodeId) {
        for (const node of nodes ?? []) {
            if (node.id === nodeId) return [node];

            const path = findNodePath(node.children, nodeId);

            if (path) return [node, ...path];
        }

        return null;
    }

    function getValidRanges(ranges, sourceLength) {
        if (!Array.isArray(ranges)) return [];

        const result = [];
        let previousEnd = 0;

        for (const range of ranges) {
            if (!validRange(range, sourceLength) || range.start < previousEnd) {
                return [];
            }

            result.push({ start: range.start, end: range.end });
            previousEnd = range.end;
        }

        return result;
    }

    function resolveOutputTarget(sections, nodeId, view, sourceLength) {
        if (!["raw", "processed"].includes(view)) return null;

        const path = findNodePath(sections, nodeId);

        if (!path) return null;

        const node = path.at(-1);
        const section = path[0];
        const rangesKey = `${view}OutputRanges`;
        const sectionRangesKey = `${view}SectionOutputRanges`;

        const direct = getValidRanges(node[rangesKey], sourceLength);

        if (direct.length) {
            return { kind: "exact", ranges: direct, message: "" };
        }

        // Nested PowerShell headings are discovered from human output.
        // Their parent Agent invocation remains the authoritative
        // execution identity in both output representations.
        if (path.length > 2) {
            const parentTool = path.slice(0, -1).reverse()
                .find(ancestor => ancestor.kind === "tool");

            if (parentTool) {
                const parentTarget = resolveOutputTarget(
                    sections, parentTool.id, view, sourceLength
                );

                if (parentTarget) {
                    return {
                        ...parentTarget,
                        kind: parentTarget.kind === "exact" ? "parent-tool" : parentTarget.kind,
                        message: parentTarget.message
                            ? `Containing Agent tool · ${parentTarget.message}`
                            : "Containing Agent tool output"
                    };
                }
            }
        }

        // Do not jump to unrelated output while the requested tool
        // is still waiting for its processed groups to be emitted.
        if (["pending", "running"].includes(node.status)
            || ["pending", "running"].includes(section.status)) {
            return {
                kind: "pending", ranges: [],
                message: "Selected output is not available yet"
            };
        }

        const omitted = view === "processed"
            && Array.isArray(node.rawOutputRanges)
            && node.rawOutputRanges.length > 0;

        const reason = omitted ? "Selected output omitted"
            : node.status === "skipped" ? "Selected tool skipped"
                : "No mapped output for this entry";

        if (node.status === "skipped") {
            const policy = getValidRanges(section[`${view}SkipPolicyRanges`], sourceLength);

            if (policy.length) {
                return {
                    kind: "skip-policy",
                    ranges: policy,
                    message: "Selected tool skipped · error policy"
                };
            }

            // Do not attribute a successful earlier invocation's
            // output to a tool that never actually executed.
            return {
                kind: "unavailable",
                ranges: [],
                message: "Selected tool skipped · no retained policy output"
            };
        }

        if (omitted) {
            const footer = getValidRanges(section[`${view}OmissionFooterRanges`], sourceLength);

            if (footer.length) {
                return {
                    kind: "omission-footer",
                    ranges: footer,
                    message: "Selected output omitted · run footer"
                };
            }
        }

        if (omitted && section.outputStats?.omittedChars > 0) {
            const own = getValidRanges(section[sectionRangesKey], sourceLength);

            if (own.length) {
                return {
                    kind: "section-summary",
                    ranges: [own.at(-1)],
                    message: `${reason} · section-level output`
                };
            }
        }

        const parent = getValidRanges(section[rangesKey], sourceLength);

        if (parent.length) {
            return {
                kind: "boundary",
                ranges: [parent[0]],
                message: `${reason} · section boundary`
            };
        }

        // A zero-budget section may have no processed text at all.
        // Prefer a real neighbouring section range over a fabricated
        // offset in an unrelated portion of the output.
        const index = sections.indexOf(section);

        for (let distance = 1; distance < sections.length; distance++) {
            for (const neighbour of [
                sections[index + distance], sections[index - distance]
            ]) {
                if (!neighbour) continue;

                const adjacent = getValidRanges(neighbour[rangesKey], sourceLength);

                if (adjacent.length) {
                    return {
                        kind: "boundary",
                        ranges: [adjacent[0]],
                        message: `${reason} · nearest mapped section`
                    };
                }
            }
        }

        return {
            kind: "unavailable",
            ranges: [],
            message: omitted ? `${reason} · available in Raw`
                : reason
        };
    }

    function resolveShellOutputTarget(entry, nodeId, view, sourceLength) {
        if (!["raw", "processed"].includes(view)) return null;

        const run = entry.shellNavigation;
        const wholeRun = run?.id === nodeId;
        const node = wholeRun ? run : findNodePath(entry.sections, nodeId)?.at(-1);

        if (!node) return null;

        const key = `${view}OutputRanges`;
        const direct = getValidRanges(node[key], sourceLength);

        if (direct.length) {
            return {
                kind: wholeRun ? "whole-shell" : "exact",
                ranges: direct,
                message: wholeRun ? "Whole Shell execution output"
                    : "Detected Shell section"
            };
        }

        if (entry.status === "running") {
            return {
                kind: "pending",
                ranges: [],
                message: "Selected Shell output is not available yet"
            };
        }

        const fallback = getValidRanges(run?.[key], sourceLength);

        if (fallback.length) {
            return {
                kind: "whole-shell",
                ranges: fallback,
                message: "No mapped section output · whole Shell execution"
            };
        }

        return {
            kind: "unavailable",
            ranges: [],
            message: "No mapped Shell output"
        };
    }

    function projectOutputRanges(source, ranges, hiddenRanges = []) {
        const valid = getValidRanges(ranges, source.length);

        if (valid.length !== ranges.length) return [];

        // Advance monotonically across the physical source. This
        // remains linear in the scanned text even with many ranges.
        let physical = 0;
        let normalized = 0;
        let hiddenIndex = 0;
        let removed = 0;

        function project(offset) {
            while (physical < offset) {
                const char = source[physical];

                if (char !== "\n" || physical === 0 || source[physical - 1] !== "\r") {
                    normalized++;
                }

                physical++;
            }

            while (hiddenIndex < hiddenRanges.length
                && hiddenRanges[hiddenIndex].end <= normalized) {
                const range = hiddenRanges[hiddenIndex++];

                removed += range.end - range.start;
            }

            const current = hiddenRanges[hiddenIndex];

            if (current && normalized >= current.start) {
                return current.start - removed;
            }

            return normalized - removed;
        }

        const projected = [];

        for (const range of valid) {
            const start = project(range.start);
            const end = project(range.end);

            // Entirely hidden SGR sequences and the LF half of a CRLF
            // have no separately selectable visible representation.
            if (end <= start) continue;

            const previous = projected.at(-1);

            if (previous?.end === start) {
                previous.end = end;
            } else {
                projected.push({ start, end });
            }
        }

        return projected;
    }

    const api = Object.freeze({
        validateSnapshot, validRange, resolveInputTarget, projectInputRange,
        resolveNavigationInput, resolveShellOutputTarget,
        findNodePath, getValidRanges, resolveOutputTarget, projectOutputRanges
    });

    if (commonJS) module.exports = api;
    else window.HistoryNavigation = api;
})();