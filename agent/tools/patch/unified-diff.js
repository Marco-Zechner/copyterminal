const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:[ \t].*)?$/;
const NO_NEWLINE = "\\ No newline at end of file";

function patchError(message, lineNumber) {
    return new Error(`Invalid patch at diff line ${lineNumber}: ${message}`);
}

function parseRange(startText, countText, lineNumber) {
    const start = Number(startText);
    const count = countText === undefined ? 1 : Number(countText);

    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(count)) {
        throw patchError("Hunk coordinates must be safe integers.", lineNumber);
    }

    if (count > 0 && start === 0) {
        throw patchError("Nonempty ranges must start at line 1 or later.", lineNumber);
    }

    const offset = count === 0 ? start : start - 1;

    if (!Number.isSafeInteger(offset + count)) {
        throw patchError("Hunk range exceeds safe integer bounds.", lineNumber);
    }

    return { start, count, offset };
}

function parseUnifiedDiff(source, checkpoint = () => {}) {
    if (typeof source !== "string" || !source.length) {
        throw new Error("Patch content must be nonempty text.");
    }

    checkpoint();

    const lines = source.split(/\r\n|\r|\n/);

    // Accept a physical line terminator after the final diff record.
    // Actual blank context/addition/removal lines still require a prefix.
    if (lines.at(-1) === "") lines.pop();

    const hunks = [];
    let index = 0;

    if (lines[index]?.startsWith("--- ")) {
        const oldHeader = lines[index].slice(4).trim();
        const newHeader = lines[index + 1]?.startsWith("+++ ")
            ? lines[index + 1].slice(4).trim()
            : "";

        if (!oldHeader || !newHeader) {
            throw patchError("Expected paired --- and +++ file headers.", index + 1);
        }

        if (/^\/dev\/null(?:[ \t]|$)/.test(oldHeader) ||
            /^\/dev\/null(?:[ \t]|$)/.test(newHeader)) {
            throw patchError("File creation and deletion are not supported.", index + 1);
        }

        // Headers are descriptive. The invocation's path is authoritative.
        index += 2;
    }

    while (index < lines.length) {
        checkpoint();

        const lineNumber = index + 1;
        const header = HUNK_HEADER.exec(lines[index]);

        if (!header) {
            throw patchError("Expected a unified diff hunk header.", lineNumber);
        }

        const oldRange = parseRange(header[1], header[2], lineNumber);
        const newRange = parseRange(header[3], header[4], lineNumber);

        const hunk = {
            lineNumber,
            oldRange,
            newRange,
            records: [],
            addedLines: 0,
            removedLines: 0
        };

        index++;

        let oldCount = 0;
        let newCount = 0;

        while (index < lines.length) {
            if ((index & 255) === 0) checkpoint();

            const line = lines[index];

            if (line.startsWith("@@")) break;

            if (line === NO_NEWLINE) {
                const previous = hunk.records.at(-1);

                if (!previous || previous.noNewline) {
                    throw patchError("Misplaced or duplicate final-newline marker.", index + 1);
                }

                previous.noNewline = true;
                index++;
                continue;
            }

            if (oldCount === oldRange.count && newCount === newRange.count) {
                throw patchError("Unexpected content after the declared hunk body.", index + 1);
            }

            const operation = line[0];

            if (![" ", "+", "-"].includes(operation)) {
                throw patchError("Hunk records must start with a space, + or -.", index + 1);
            }

            const record = {
                operation,
                text: line.slice(1),
                lineNumber: index + 1,
                noNewline: false
            };

            if (operation !== "+") oldCount++;
            if (operation !== "-") newCount++;

            if (operation === "+") hunk.addedLines++;
            if (operation === "-") hunk.removedLines++;

            if (oldCount > oldRange.count || newCount > newRange.count) {
                throw patchError("Hunk body exceeds its declared line counts.", index + 1);
            }

            hunk.records.push(record);
            index++;
        }

        if (oldCount !== oldRange.count || newCount !== newRange.count) {
            throw patchError(
                `Hunk count mismatch: expected ${oldRange.count} old and ${newRange.count} new lines, found ${oldCount} old and ${newCount} new lines.`,
                lineNumber
            );
        }

        if (!hunk.addedLines && !hunk.removedLines) {
            throw patchError("A hunk must contain at least one addition or removal.", lineNumber);
        }

        hunks.push(hunk);
    }

    if (!hunks.length) {
        throw new Error("Patch must contain at least one hunk.");
    }

    checkpoint();

    return hunks;
}

function applyUnifiedDiff(originalLines, hasFinalNewline, source, checkpoint = () => {}) {
    if (!Array.isArray(originalLines) || typeof hasFinalNewline !== "boolean") {
        throw new Error("Invalid original file line representation.");
    }

    const hunks = parseUnifiedDiff(source, checkpoint);

    const output = [];
    const newFinalMarkers = [];

    let cursor = 0;
    let previous = null;
    let addedLines = 0;
    let removedLines = 0;

    function copyUntil(end) {
        while (cursor < end) {
            if ((cursor & 255) === 0) checkpoint();

            output.push(originalLines[cursor++]);
        }
    }

    for (const hunk of hunks) {
        checkpoint();

        const { oldRange, newRange, lineNumber } = hunk;
        const end = oldRange.offset + oldRange.count;

        if (oldRange.offset > originalLines.length || end > originalLines.length) {
            throw patchError("Hunk exceeds the original file length.", lineNumber);
        }

        if (oldRange.offset < cursor) {
            throw patchError("Hunks overlap or are out of order.", lineNumber);
        }

        // Multiple hunks starting at the same insertion coordinate
        // are ambiguous. Require a single combined hunk instead.
        if (previous && oldRange.offset === previous.oldRange.offset &&
            (oldRange.count === 0 || previous.oldRange.count === 0)) {
            throw patchError("Ambiguous hunks at the same original position.", lineNumber);
        }

        copyUntil(oldRange.offset);

        if (newRange.offset !== output.length) {
            throw patchError(
                `New-file coordinate mismatch: expected offset ${output.length}, got ${newRange.offset}.`,
                lineNumber
            );
        }

        for (let index = 0; index < hunk.records.length; index++) {
            if ((index & 255) === 0) checkpoint();

            const record = hunk.records[index];

            if (record.operation !== "+") {
                if (originalLines[cursor] !== record.text) {
                    const kind = record.operation === "-" ? "Removal" : "Context";

                    throw patchError(
                        `${kind} mismatch at original file line ${cursor + 1}.`,
                        record.lineNumber
                    );
                }

                if (record.noNewline &&
                    (cursor !== originalLines.length - 1 || hasFinalNewline)) {
                    throw patchError(
                        "Old-file final-newline marker does not match the original file.",
                        record.lineNumber
                    );
                }

                cursor++;
            }

            if (record.operation !== "-") {
                if (record.noNewline) {
                    newFinalMarkers.push({
                        offset: output.length,
                        lineNumber: record.lineNumber
                    });
                }

                output.push(record.text);
            }
        }

        if (cursor !== end || output.length !== newRange.offset + newRange.count) {
            throw patchError("Hunk application produced inconsistent line counts.", lineNumber);
        }

        addedLines += hunk.addedLines;
        removedLines += hunk.removedLines;
        previous = hunk;
    }

    copyUntil(originalLines.length);

    for (const marker of newFinalMarkers) {
        if (marker.offset !== output.length - 1) {
            throw patchError(
                "New-file final-newline marker must refer to the final output line.",
                marker.lineNumber
            );
        }

        if (hasFinalNewline) {
            throw patchError(
                "Patch requests changing the original final-newline behavior.",
                marker.lineNumber
            );
        }
    }

    // Without a final newline, a trailing empty logical line cannot
    // be represented distinctly from a file ending with a newline.
    if (!hasFinalNewline && output.length && output.at(-1) === "") {
        throw new Error("Patch would introduce a final newline into a file without one.");
    }

    checkpoint();

    return {
        lines: output,
        hunkCount: hunks.length,
        addedLines,
        removedLines
    };
}

module.exports = { parseUnifiedDiff, applyUnifiedDiff };