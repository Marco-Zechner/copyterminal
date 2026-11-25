(() => {
    const { normalizeEditorText, findChangedRange } =
        typeof module !== "undefined" && module.exports
            ? require("./editor-source")
            : window.EditorSource;

    const REGION_KEYS = Object.freeze(["prefix", "raw", "suffix"]);

    function projectSources(parts) {
        let source = "";
        const regions = {};

        for (const key of REGION_KEYS) {
            const value = parts[key];

            if (typeof value !== "string") {
                throw new TypeError(`Missing source region: ${key}`);
            }

            // Nonempty editor regions are separated by a logical newline.
            // Existing line endings take precedence over virtual separators.
            // Empty regions contribute neither text nor separators.
            const separator = source.length && value.length &&
                !/[\r\n]$/.test(source) && !/^[\r\n]/.test(value)
                ? "\n" : "";

            source += separator;

            const sourceStart = source.length;
            let viewStart = normalizeEditorText(source).length;

            // A CRLF can span two editors. Both native textareas display
            // their own newline, but the combined document contains one.
            if (source.endsWith("\r") && value.startsWith("\n")) {
                viewStart--;
            }

            source += value;

            regions[key] = {
                sourceStart,
                sourceEnd: source.length,
                separatorBefore: separator,
                viewStart,
                viewEnd: normalizeEditorText(source).length,
                text: normalizeEditorText(value)
            };
        }

        return { source, text: normalizeEditorText(source), regions };
    }

    function sliceTokens(tokens, start, end) {
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
            start < 0 || end < start) {
            throw new RangeError("Invalid highlight range.");
        }

        let position = 0;

        function visit(value) {
            if (Array.isArray(value)) {
                const result = [];

                for (const child of value) {
                    const sliced = visit(child);

                    if (sliced !== null) result.push(sliced);
                }

                return result.length ? result : null;
            }

            if (typeof value === "string") {
                const from = Math.max(0, start - position);
                const to = Math.min(value.length, end - position);

                position += value.length;

                return from < to ? value.slice(from, to) : null;
            }

            if (!value || typeof value.type !== "string") {
                throw new Error("Invalid highlight token.");
            }

            const content = visit(value.content);

            if (content === null) return null;

            return { type: value.type, alias: value.alias, content };
        }

        const result = visit(tokens);

        if (end > position) {
            throw new RangeError("Highlight range exceeds tokenized source.");
        }

        if (result === null) return [];

        return Array.isArray(result) ? result : [result];
    }

    function flattenTokens(tokens) {
        if (typeof tokens === "string") return tokens;
        if (Array.isArray(tokens)) return tokens.map(flattenTokens).join("");

        return flattenTokens(tokens.content);
    }

    function projectTokens(document, tokens) {
        if (flattenTokens(tokens) !== document.text) {
            throw new Error("Tokenized document does not match source.");
        }

        const result = {};

        for (const key of REGION_KEYS) {
            const region = document.regions[key];
            const sliced = sliceTokens(tokens, region.viewStart, region.viewEnd);

            if (flattenTokens(sliced) !== region.text) {
                throw new Error(`Highlight projection mismatch: ${key}`);
            }

            result[key] = { text: region.text, tokens: sliced };
        }

        return result;
    }

    function reconcileTokens(previousText, previousTokens, nextText) {
        if (flattenTokens(previousTokens) !== previousText) {
            throw new Error("Previous highlight tokens do not match source.");
        }

        if (previousText === nextText) return previousTokens;

        const { start, end, nextEnd } = findChangedRange(previousText, nextText);

        const result = [
            ...sliceTokens(previousTokens, 0, start),
            nextText.slice(start, nextEnd),
            ...sliceTokens(previousTokens, end, previousText.length)
        ];

        if (flattenTokens(result) !== nextText) {
            throw new Error("Provisional highlights do not match current text.");
        }

        return result;
    }

    function getLineNumberLayout(document) {
        const regions = {};
        const claimedLines = new Set();
        const lastNonemptyRegion = REGION_KEYS.findLast(key => document.regions[key].text.length > 0);
        const maximum = document.text.split("\n").length;

        for (const key of REGION_KEYS) {
            const region = document.regions[key];
            const firstLine = document.text.slice(0, region.viewStart).split("\n").length;
            const rows = region.text.split("\n");
            const lineCount = rows.length;
            const lastLine = firstLine + lineCount - 1;
            const unnumberedRows = [];

            for (let i = 0; i < lineCount; i++) {
                const line = firstLine + i;

                // A final empty textarea row is only a real document row
                // when it belongs to the final nonempty source region.
                const ownsLine = region.text.length > 0 &&
                    (i < lineCount - 1 || rows[i].length > 0 || key === lastNonemptyRegion);

                // A split CRLF can expose the same source line in two editors.
                if (!ownsLine || claimedLines.has(line)) {
                    unnumberedRows.push(i);
                } else {
                    claimedLines.add(line);
                }
            }

            regions[key] = { firstLine, lastLine, lineCount, unnumberedRows };
        }

        return {
            regions,
            digits: Math.max(2, String(maximum).length)
        };
    }

    function partitionAgentTokens(tokens) {
        const segments = [];
        let position = 0;
        let start = 0;
        let block = false;
        let focusGroup = null;
        let pending = [];

        function flush() {
            if (position > start) {
                segments.push({ start, end: position, block, focusGroup, tokens: pending });
            }

            start = position;
            pending = [];
        }

        for (const token of tokens) {
            const fence = typeof token === "object" &&
                token !== null && token.type === "agent-fence";

            if (fence && !block) {
                flush();
                block = true;
                focusGroup = token.focusGroup ?? null;
                pending.push(token);
                position += flattenTokens(token).length;
            } else {
                pending.push(token);
                position += flattenTokens(token).length;

                if (fence && block) {
                    flush();
                    block = false;
                    focusGroup = null;
                }
            }
        }

        flush();
        return segments;
    }

    function getFocusedBlock(segments, start, end = start) {
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
            start < 0 || end < start) {
            return null;
        }

        const index = segments.findIndex(segment =>
            segment.block && start >= segment.start && end <= segment.end);

        if (index < 0) return null;

        const group = segments[index].focusGroup;

        // Return a stable representative for the entire replacement pair.
        // Moving between its payloads must not invalidate the projection.
        return group == null ? index : segments.findIndex(segment =>
            segment.block && segment.focusGroup === group);
    }

    function applyAgentFocus(segments, focusedBlock = null) {
        const result = [];
        const focusedGroup = segments[focusedBlock]?.focusGroup;

        for (const [index, segment] of segments.entries()) {
            const focused = index === focusedBlock ||
                (segment.block && focusedGroup != null && segment.focusGroup === focusedGroup);

            const dimmed = focusedBlock === null ? segment.block : !focused;

            if (dimmed) {
                result.push({
                    type: "agent-focus-dim",
                    content: segment.tokens
                });
            } else {
                result.push(...segment.tokens);
            }
        }

        return result;
    }

    // Bounded LCS with common prefix/suffix trimming. The shared budget
    // applies to both line alignment and subsequent character comparisons.
    function matchingItems(before, after, budget) {
        const matches = [];
        let start = 0;
        let oldEnd = before.length;
        let newEnd = after.length;

        while (start < oldEnd && start < newEnd && before[start] === after[start]) {
            matches.push([start, start]);
            start++;
        }

        while (oldEnd > start && newEnd > start &&
            before[oldEnd - 1] === after[newEnd - 1]) {
            oldEnd--;
            newEnd--;
        }

        const rows = oldEnd - start;
        const cols = newEnd - start;

        if (rows && cols) {
            const cells = (rows + 1) * (cols + 1);

            if (cells > budget.remaining) return null;

            budget.remaining -= cells;

            const stride = cols + 1;
            const table = new Uint32Array(cells);

            for (let i = rows - 1; i >= 0; i--) {
                for (let j = cols - 1; j >= 0; j--) {
                    const index = i * stride + j;

                    table[index] = before[start + i] === after[start + j]
                        ? 1 + table[index + stride + 1]
                        : Math.max(table[index + stride], table[index + 1]);
                }
            }

            let i = 0;
            let j = 0;

            while (i < rows && j < cols) {
                if (before[start + i] === after[start + j]) {
                    matches.push([start + i++, start + j++]);
                } else if (table[(i + 1) * stride + j] >= table[i * stride + j + 1]) {
                    i++;
                } else {
                    j++;
                }
            }
        }

        while (oldEnd < before.length && newEnd < after.length) {
            matches.push([oldEnd++, newEnd++]);
        }

        return matches;
    }

    function offsetsFor(items) {
        const offsets = [0];

        for (const item of items) {
            offsets.push(offsets[offsets.length - 1] + item.length);
        }

        return offsets;
    }

    function visitGaps(matches, oldLength, newLength, callback) {
        let oldStart = 0;
        let newStart = 0;

        for (const [oldIndex, newIndex] of [...matches, [oldLength, newLength]]) {
            if (oldIndex > oldStart || newIndex > newStart) {
                if (callback(oldStart, oldIndex, newStart, newIndex) === false) {
                    return false;
                }
            }

            oldStart = oldIndex + 1;
            newStart = newIndex + 1;
        }

        return true;
    }

    function sharedWordEdges(before, after) {
        const oldChars = Array.from(before);
        const newChars = Array.from(after);
        const shortest = Math.min(oldChars.length, newChars.length);

        let prefix = 0;
        let suffix = 0;

        while (prefix < shortest && oldChars[prefix] === newChars[prefix]) {
            prefix++;
        }

        while (suffix < shortest - prefix &&
            oldChars[oldChars.length - 1 - suffix] ===
            newChars[newChars.length - 1 - suffix]) {
            suffix++;
        }

        const shared = prefix + suffix;
        const longest = Math.max(oldChars.length, newChars.length);

        // A genuine partial edit retains at least half of the longer word,
        // with at least two shared characters. Compare only contiguous
        // edges, never coincidentally matching internal characters.
        if (shared < 2 || shared * 2 < longest) return null;

        return {
            prefix: oldChars.slice(0, prefix).join("").length,
            suffix: suffix ? oldChars.slice(-suffix).join("").length : 0
        };
    }

    function retainLineAnchors(matches, oldLines, newLines) {
        const anchors = [];

        // Keep contiguous exact-match runs containing meaningful content.
        // Preserve exact common document edges as well. Isolated braces,
        // separators and blank lines inside rewrites are weak anchors.
        for (let start = 0; start < matches.length;) {
            let end = start + 1;

            while (end < matches.length &&
                matches[end][0] === matches[end - 1][0] + 1 &&
                matches[end][1] === matches[end - 1][1] + 1) {
                end++;
            }

            const run = matches.slice(start, end);
            const first = run[0];
            const last = run[run.length - 1];

            const commonEdge = (first[0] === 0 && first[1] === 0) ||
                (last[0] === oldLines.length - 1 && last[1] === newLines.length - 1);

            const meaningful = run.some(([index]) =>
                /[\p{L}\p{M}\p{N}_$]/u.test(oldLines[index]));

            if (commonEdge || meaningful) {
                for (const match of run) anchors.push(match);
            }

            start = end;
        }

        return anchors;
    }

    function getReplacementRanges(before, after) {
        if (before === after) return { before: [], after: [] };

        if (before.length + after.length > 200000) return null;

        const budget = { remaining: 1000000 };
        const result = { before: [], after: [] };

        const splitLines = text => text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
        const splitWords = text => text.match(/[\p{L}\p{M}\p{N}_$]+|[^\S\r\n]+|\r\n|[\s\S]/gu) ?? [];
        const isWord = text => /^[\p{L}\p{M}\p{N}_$]+$/u.test(text);

        const oldLines = splitLines(before);
        const newLines = splitLines(after);
        const oldOffsets = offsetsFor(oldLines);
        const newOffsets = offsetsFor(newLines);

        const lineContent = line => line.replace(/(?:\r\n|\r|\n)$/, "");
        const oldContents = oldLines.map(lineContent);
        const newContents = newLines.map(lineContent);

        const matches = matchingItems(oldContents, newContents, budget);

        if (!matches) return null;

        const lineMatches = retainLineAnchors(matches, oldLines, newLines);

        function addRange(target, start, end) {
            if (start === end) return;

            const previous = target[target.length - 1];

            if (previous && previous.end === start) {
                previous.end = end;
            } else {
                target.push({ start, end });
            }
        }

        function markSection(oldStart, oldEnd, newStart, newEnd) {
            addRange(result.before, oldOffsets[oldStart], oldOffsets[oldEnd]);
            addRange(result.after, newOffsets[newStart], newOffsets[newEnd]);
        }

        function compareLineEndings(oldIndex, newIndex) {
            const oldEnding = oldLines[oldIndex].slice(oldContents[oldIndex].length);
            const newEnding = newLines[newIndex].slice(newContents[newIndex].length);

            if (oldEnding === newEnding) return;

            const bothFinal = oldIndex === oldLines.length - 1 &&
                newIndex === newLines.length - 1;

            // A line becoming internal because more lines were appended
            // must not appear modified solely because it gains a separator.
            if (!bothFinal && (!oldEnding || !newEnding)) return;

            addRange(result.before, oldOffsets[oldIndex] + oldContents[oldIndex].length, oldOffsets[oldIndex + 1]);
            addRange(result.after, newOffsets[newIndex] + newContents[newIndex].length, newOffsets[newIndex + 1]);
        }

        function analyzeLine(oldIndex, newIndex, comparisonBudget = budget) {
            const oldWords = splitWords(oldContents[oldIndex]);
            const newWords = splitWords(newContents[newIndex]);

            const oldWordOffsets = offsetsFor(oldWords);
            const newWordOffsets = offsetsFor(newWords);

            const wordMatches = matchingItems(oldWords, newWords, comparisonBudget);

            if (!wordMatches) return null;

            const oldCount = oldWords.filter(isWord).length;
            const newCount = newWords.filter(isWord).length;
            const numeric = /^\p{N}+$/u;

            let corresponding = wordMatches.filter(([index]) => isWord(oldWords[index])).length;

            const gaps = [];

            visitGaps(wordMatches, oldWords.length, newWords.length, (a, b, c, d) => {
                let partial = null;

                // Numbers represent complete values, not identifiers.
                // Never retain coincidentally shared digits in a numeric edit.
                if (b - a === 1 && d - c === 1 &&
                    isWord(oldWords[a]) && isWord(newWords[c]) &&
                    !numeric.test(oldWords[a]) && !numeric.test(newWords[c])) {
                    partial = sharedWordEdges(oldWords[a], newWords[c]);

                    if (partial) corresponding += 0.5;
                }

                gaps.push({ a, b, c, d, partial });
            });

            const similarity = corresponding / Math.max(1, oldCount, newCount);

            return { similarity, gaps, oldWordOffsets, newWordOffsets };
        }

        function compareLine(oldIndex, newIndex) {
            if (oldContents[oldIndex] === newContents[newIndex]) {
                compareLineEndings(oldIndex, newIndex);
                return true;
            }

            const analysis = analyzeLine(oldIndex, newIndex);

            if (!analysis) return false;

            if (analysis.similarity < 0.5) {
                markSection(oldIndex, oldIndex + 1, newIndex, newIndex + 1);
                return true;
            }

            const { gaps, oldWordOffsets, newWordOffsets } = analysis;
            const oldBase = oldOffsets[oldIndex];
            const newBase = newOffsets[newIndex];

            for (const { a, b, c, d, partial } of gaps) {
                const prefix = partial?.prefix ?? 0;
                const suffix = partial?.suffix ?? 0;

                addRange(result.before, oldBase + oldWordOffsets[a] + prefix,
                    oldBase + oldWordOffsets[b] - suffix);

                addRange(result.after, newBase + newWordOffsets[c] + prefix,
                    newBase + newWordOffsets[d] - suffix);
            }

            compareLineEndings(oldIndex, newIndex);
            return true;
        }

        function alignChangedLines(oldStart, oldEnd, newStart, newEnd) {
            const rows = oldEnd - oldStart;
            const cols = newEnd - newStart;
            const stride = cols + 1;
            const cells = (rows + 1) * stride;

            // Similarity matching is optional. Reserve comparison capacity
            // for the precise diffs and other changed regions.
            const allowance = Math.min(150000, Math.floor(budget.remaining / 2));

            if (rows * cols > 4096 || cells * 2 > allowance) return [];

            const local = { remaining: allowance - cells * 2 };

            try {
                const scores = new Uint32Array(cells);
                const table = new Uint32Array(cells);

                for (let i = rows - 1; i >= 0; i--) {
                    for (let j = cols - 1; j >= 0; j--) {
                        const oldIndex = oldStart + i;
                        const newIndex = newStart + j;
                        const index = i * stride + j;

                        // Charge candidate inspection as well as LCS cells.
                        local.remaining -= oldContents[oldIndex].length + newContents[newIndex].length + 1;

                        if (local.remaining < 0) {
                            local.remaining = 0;
                            return [];
                        }

                        if (oldContents[oldIndex].trim() && newContents[newIndex].trim()) {
                            const analysis = analyzeLine(oldIndex, newIndex, local);

                            if (!analysis) return [];

                            // Use a stricter threshold for speculative line
                            // alignment than for already paired lines.
                            if (analysis.similarity >= 2 / 3) {
                                scores[index] = 1000 + Math.round(analysis.similarity * 1000);
                            }
                        }

                        const skip = Math.max(table[index + stride], table[index + 1]);
                        const pair = scores[index] ? scores[index] + table[index + stride + 1] : 0;

                        table[index] = Math.max(skip, pair);
                    }
                }

                const aligned = [];
                let i = 0;
                let j = 0;

                while (i < rows && j < cols) {
                    const index = i * stride + j;

                    if (scores[index] &&
                        table[index] === scores[index] + table[index + stride + 1]) {
                        aligned.push([oldStart + i++, newStart + j++]);
                    } else if (table[index + stride] >= table[index + 1]) {
                        i++;
                    } else {
                        j++;
                    }
                }

                return aligned;
            } finally {
                budget.remaining -= allowance - local.remaining;
            }
        }

        function compareSection(oldStart, oldEnd, newStart, newEnd) {
            const oldCount = oldEnd - oldStart;
            const newCount = newEnd - newStart;

            if (!oldCount || !newCount) {
                markSection(oldStart, oldEnd, newStart, newEnd);
                return true;
            }

            if (oldCount === newCount) {
                for (let i = 0; i < oldCount; i++) {
                    if (!compareLine(oldStart + i, newStart + i)) return false;
                }

                return true;
            }

            const aligned = alignChangedLines(oldStart, oldEnd, newStart, newEnd);
            let oldCursor = oldStart;
            let newCursor = newStart;

            for (const [oldIndex, newIndex] of aligned) {
                markSection(oldCursor, oldIndex, newCursor, newIndex);

                if (!compareLine(oldIndex, newIndex)) return false;

                oldCursor = oldIndex + 1;
                newCursor = newIndex + 1;
            }

            markSection(oldCursor, oldEnd, newCursor, newEnd);
            return true;
        }

        let oldCursor = 0;
        let newCursor = 0;

        for (const [oldIndex, newIndex] of lineMatches) {
            if (!compareSection(oldCursor, oldIndex, newCursor, newIndex)) return null;

            compareLineEndings(oldIndex, newIndex);

            oldCursor = oldIndex + 1;
            newCursor = newIndex + 1;
        }

        if (!compareSection(oldCursor, oldLines.length, newCursor, newLines.length)) return null;

        return result;
    }

    // Classify display-only subdivisions of a changed source range.
    // The underlying replacement ranges remain unchanged.
    function getReplacementDecorationParts(source, start, end) {
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
            start < 0 || end < start || end > source.length) {
            throw new RangeError("Invalid replacement decoration range.");
        }

        if (start === end) return [];

        const parts = [];

        function add(from, to, kind = null) {
            if (from >= to) return;

            const previous = parts.at(-1);

            // Keep individual blank-line markers separate.
            if (kind !== "line-break" && previous?.kind === kind && previous.end === from) {
                previous.end = to;
            } else {
                parts.push({ start: from, end: to, kind });
            }
        }

        // Find the containing line, including a CRLF if the range starts
        // between its two characters.
        let searchEnd = start - 1;

        if (source[start] === "\n" && source[start - 1] === "\r") searchEnd--;

        const lineStart = searchEnd < 0 ? 0 : Math.max(
            source.lastIndexOf("\n", searchEnd),
            source.lastIndexOf("\r", searchEnd)
        ) + 1;

        const lines = /([^\r\n]*)(\r\n|\r|\n|$)/g;
        lines.lastIndex = lineStart;

        let match;

        while ((match = lines.exec(source)) !== null && match[0].length) {
            const base = match.index;
            const contentEnd = base + match[1].length;
            const lineEnd = base + match[0].length;
            const from = Math.max(start, base);
            const to = Math.min(end, lineEnd);

            if (from < to) {
                const leading = match[1].match(/^[ \t]*/)[0].length;
                const firstText = base + leading;

                if (firstText === contentEnd || from >= contentEnd) {
                    // Blank lines and standalone changed line endings
                    // require a marker because they have no visible glyph.
                    add(from, to, "line-break");
                } else if (from < firstText && to > firstText) {
                    // Indentation covered by a larger changed statement.
                    add(from, firstText, "indent");
                    add(firstText, to);
                } else {
                    // A change limited to indentation or other spacing
                    // is an actual whitespace edit, not incidental padding.
                    add(from, to);
                }
            }

            if (lineEnd >= end) break;
        }

        return parts;
    }

    function decorateReplacement(tokens, ranges, type, length) {
        if (!ranges.length) return tokens;

        const result = [];
        let cursor = 0;

        for (const range of ranges) {
            result.push(...sliceTokens(tokens, cursor, range.start));

            result.push({
                type,
                content: sliceTokens(tokens, range.start, range.end)
            });

            cursor = range.end;
        }

        result.push(...sliceTokens(tokens, cursor, length));

        return result;
    }

    function highlightReplacement(beforeTokens, afterTokens, stripFinalEol = false) {
        const beforeSource = flattenTokens(beforeTokens);
        const afterSource = flattenTokens(afterTokens);

        // Raw fenced payloads include their structural final newline.
        // It is not part of the actual replacement content.
        const content = text => stripFinalEol
            ? text.replace(/(?:\r\n|\r|\n)$/, "")
            : text;

        const ranges = getReplacementRanges(content(beforeSource), content(afterSource));

        const unchanged = { before: beforeTokens, after: afterTokens };

        if (!ranges) return unchanged;

        // Repeated token slicing is also bounded independently of the
        // comparison algorithm. Fall back to ordinary syntax colors.
        const count = ranges.before.length + ranges.after.length;
        const size = beforeSource.length + afterSource.length;

        if (count > 512 || size * count > 4000000) return unchanged;

        return {
            before: decorateReplacement(beforeTokens, ranges.before,
                "replace-removed", beforeSource.length),
            after: decorateReplacement(afterTokens, ranges.after,
                "replace-added", afterSource.length)
        };
    }

    const api = {
        REGION_KEYS, projectSources, getLineNumberLayout, sliceTokens,
        flattenTokens, projectTokens, reconcileTokens,
        partitionAgentTokens, getFocusedBlock, applyAgentFocus,
        getReplacementRanges, highlightReplacement, getReplacementDecorationParts
    };

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.HighlightProjection = api;
    }
})();