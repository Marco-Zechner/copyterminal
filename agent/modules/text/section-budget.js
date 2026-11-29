const EMPTY_LINE_STATS = Object.freeze({
    truncatedLines: 0,
    omittedChars: 0,
    compactLines: 0
});

function fullSummary(omittedChars, lineStats) {
    return [
        "",
        "[SECTION OUTPUT SUMMARY]",
        `Additional output omitted: ${omittedChars} characters`,
        `Lines truncated: ${lineStats.truncatedLines}`,
        `Characters omitted by line truncation: ${lineStats.omittedChars}`,
        `Compact truncations: ${lineStats.compactLines}`,
        ""
    ].join("\r\n");
}

function compactSummary(omittedChars, lineStats) {
    return `\r\n[O=${omittedChars} L=${lineStats.truncatedLines} C=${lineStats.omittedChars} M=${lineStats.compactLines}]\r\n`;
}

// Reserve enough space for all counters at their maximum safe
// integer width, including line endings and structural metadata.
const SUMMARY_RESERVE = fullSummary(Number.MAX_SAFE_INTEGER, {
    truncatedLines: Number.MAX_SAFE_INTEGER,
    omittedChars: Number.MAX_SAFE_INTEGER,
    compactLines: Number.MAX_SAFE_INTEGER
}).length;

function groupLength(records) {
    if (!Array.isArray(records) || !records.length) {
        throw new Error("An output group must contain records.");
    }

    let chars = 0;

    for (const record of records) {
        if (!record || !["content", "structural"].includes(record.kind) ||
            typeof record.text !== "string" ||
            typeof record.ending !== "string") {
            throw new Error("Invalid output group record.");
        }

        chars += record.text.length + record.ending.length;
    }

    return chars;
}

function createSectionBudget({ onGroup, maxOutputChars = null } = {}) {
    if (typeof onGroup !== "function") {
        throw new Error("A section budget group callback is required.");
    }

    if (maxOutputChars !== null &&
        (!Number.isSafeInteger(maxOutputChars) || maxOutputChars < 0)) {
        throw new Error("maxOutputChars must be a non-negative safe integer or null.");
    }

    const limited = maxOutputChars !== null;
    const streamingLimit = limited
        ? Math.max(0, maxOutputChars - SUMMARY_RESERVE)
        : Infinity;

    let emittedChars = 0;
    let omittedChars = 0;
    let heldChars = 0;
    let exhausted = false;
    let finished = false;

    // Hold only the pending tail near the budget boundary.
    // Storage is bounded by the summary reserve plus at most
    // one incoming atomic group that crosses that boundary.
    const held = [];

    function forward(records, chars, owner = null) {
        if (!chars) return;

        if (limited && emittedChars + chars > maxOutputChars) {
            throw new Error("Section output budget invariant violated.");
        }

        emittedChars += chars;

        onGroup(records, owner);
    }

    function writeGroup(records, owner = null) {
        if (finished) {
            throw new Error("Section output budget is already finished.");
        }

        const chars = groupLength(records);

        if (!chars) return;

        if (exhausted) {
            omittedChars += chars;
            return;
        }

        if (!limited) {
            forward(records, chars, owner);
            return;
        }

        if (emittedChars + heldChars + chars > maxOutputChars) {
            // Once the ordered output prefix ends, do not resume
            // forwarding later groups, even if they are smaller.
            exhausted = true;
            omittedChars += chars;
            return;
        }

        if (!held.length && emittedChars + chars <= streamingLimit) {
            forward(records, chars, owner);
            return;
        }

        held.push({ records, chars, owner });
        heldChars += chars;
    }

    function discardLastHeldGroup() {
        const group = held.pop();

        heldChars -= group.chars;
        omittedChars += group.chars;
    }

    function releaseHeldGroups() {
        for (const group of held) {
            forward(group.records, group.chars, group.owner);
        }

        held.length = 0;
        heldChars = 0;
    }

    function validateLineStats(lineStats) {
        for (const key of Object.keys(EMPTY_LINE_STATS)) {
            if (!Number.isSafeInteger(lineStats[key]) || lineStats[key] < 0) {
                throw new Error(`Invalid line truncation statistic: ${key}`);
            }
        }
    }

    function finish(lineStats = EMPTY_LINE_STATS) {
        if (finished) {
            throw new Error("Section output budget is already finished.");
        }

        validateLineStats(lineStats);

        finished = true;

        let summaryMode = "none";
        let summary = "";

        if (omittedChars || lineStats.truncatedLines) {
            if (!limited) {
                summaryMode = "full";
                summary = fullSummary(omittedChars, lineStats);
            } else {
                const remaining = maxOutputChars - emittedChars;
                const worstOmitted = omittedChars + heldChars;

                // Prefer complete metadata. If even dropping the
                // entire held tail cannot fit the full summary,
                // try the compact exact representation instead.
                let format;

                if (fullSummary(worstOmitted, lineStats).length <= remaining) {
                    summaryMode = "full";
                    format = fullSummary;
                } else if (compactSummary(worstOmitted, lineStats).length <= remaining) {
                    summaryMode = "compact";
                    format = compactSummary;
                } else if (remaining >= 1) {
                    summaryMode = "indicator";
                    format = () => "\u2026";
                } else {
                    summaryMode = "none";
                    format = () => "";
                }

                summary = format(omittedChars, lineStats);

                while (held.length &&
                    heldChars + summary.length > remaining) {
                    discardLastHeldGroup();
                    summary = format(omittedChars, lineStats);
                }
            }
        }

        // If no summary was needed, release the complete held tail.
        // An exactly fitting section therefore remains unchanged.
        releaseHeldGroups();

        if (summary) {
            forward([{
                kind: "structural",
                decorationKind: "truncation",
                text: summary,
                ending: "",
                continued: false,
                final: true
            }], summary.length);
        }

        return {
            emittedChars,
            omittedChars,
            truncatedLines: lineStats.truncatedLines,
            truncatedChars: lineStats.omittedChars,
            compactLines: lineStats.compactLines,
            summaryChars: summary.length,
            summaryMode
        };
    }

    function getBufferedChars() {
        return heldChars;
    }

    return { writeGroup, finish, getBufferedChars };
}

module.exports = {
    createSectionBudget,
    SUMMARY_RESERVE
};