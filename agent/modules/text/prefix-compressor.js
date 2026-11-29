const { escapeLiteral } = require("./compression-format");

const PREFIX_LIMITS = Object.freeze({
    minPrefixChars: 8,
    minSavings: 4,
    maxPrefixChars: 1024,
    maxLineChars: 8192,
    maxGroupLines: 64
});

function commonPrefixLength(left, right, limit = PREFIX_LIMITS.maxPrefixChars) {
    const maximum = Math.min(left.length, right.length, limit);

    let length = 0;

    while (length < maximum && left.charCodeAt(length) === right.charCodeAt(length)) {
        length++;
    }

    // Do not end a shared prefix in the middle of a surrogate pair.
    if (length > 0) {
        const last = left.charCodeAt(length - 1);
        const leftNext = left.charCodeAt(length);
        const rightNext = right.charCodeAt(length);

        if (last >= 0xD800 && last <= 0xDBFF &&
            ((leftNext >= 0xDC00 && leftNext <= 0xDFFF) ||
             (rightNext >= 0xDC00 && rightNext <= 0xDFFF))) {
            length--;
        }
    }

    return length;
}

function usefulPrefixLength(left, right) {
    const length = commonPrefixLength(left, right);

    if (length < PREFIX_LIMITS.minPrefixChars ||
        !left.slice(0, length).trim()) {
        return 0;
    }

    return length;
}

function substantiallyBetter(stronger, weaker) {
    return stronger >= weaker + 4 && stronger * 4 >= weaker * 5;
}

function isCandidate(record) {
    return record.kind === "content" &&
        record.final &&
        !record.continued &&
        record.text.length > 0 &&
        record.text.length <= PREFIX_LIMITS.maxLineChars &&
        Boolean(record.text.trim());
}

// The grouping stage does not make encoding decisions.
//
// Each stored prefix length describes the common prefix of all lines
// from the beginning of the candidate through that particular line.
// This allows the final line to be detached without rescanning the
// remaining group.
function createPrefixGrouper({ onCandidate } = {}) {
    if (typeof onCandidate !== "function") {
        throw new Error("A prefix candidate callback is required.");
    }

    let records = [];
    let prefixes = [];

    function flush() {
        if (!records.length) return;

        const candidate = {
            records,
            prefixLength: prefixes.at(-1) || 0
        };

        records = [];
        prefixes = [];

        onCandidate(candidate);
    }

    function begin(record) {
        records = [record];
        prefixes = [0];
    }

    function write(record) {
        if (!isCandidate(record)) {
            flush();

            onCandidate({ records: [record], prefixLength: 0 });
            return;
        }

        if (!records.length) {
            begin(record);
            return;
        }

        // A partial logical line cannot be followed by another line
        // in the same candidate group.
        if (!records.at(-1).ending) {
            flush();
            begin(record);
            return;
        }

        const previous = records.at(-1);
        const pairing = usefulPrefixLength(previous.text, record.text);

        if (!pairing) {
            flush();
            begin(record);
            return;
        }

        if (records.length > 1) {
            const currentPrefix = prefixes.at(-1);

            if (substantiallyBetter(pairing, currentPrefix)) {
                // The final pending line belongs more naturally with
                // the incoming line. Remove it before emitting the
                // preceding candidate.
                const pending = records.pop();
                prefixes.pop();

                flush();
                begin(pending);
            } else if (substantiallyBetter(currentPrefix, pairing)) {
                // Preserve an already strong group rather than
                // weakening its prefix to include an unrelated line.
                flush();
                begin(record);
                return;
            }
        }

        const nextPrefix = records.length === 1
            ? pairing
            : Math.min(prefixes.at(-1), pairing);

        records.push(record);
        prefixes.push(nextPrefix);

        if (records.length >= PREFIX_LIMITS.maxGroupLines) {
            flush();
        }
    }

    function getBufferedLines() {
        return records.length;
    }

    function getBufferedChars() {
        return records.reduce((total, record) => total + record.text.length + record.ending.length, 0);
    }

    return { write, flush, getBufferedLines, getBufferedChars };
}

// Encoding is separate from grouping. A conceptually valid group
// may still cost more characters than it saves.
function encodePrefixGroup(records, prefixLength) {
    if (records.length < 2 || prefixLength < PREFIX_LIMITS.minPrefixChars) {
        return null;
    }

    const prefix = records[0].text.slice(0, prefixLength);

    const header = {
        kind: "structural",
        decorationKind: "compression",
        text: `[COMMON_PREFIX count=${records.length} prefix=${JSON.stringify(prefix)}]`,
        ending: "\n",
        continued: false,
        final: true
    };

    const suffixes = records.map(record => ({
        ...record,
        prefixSuffix: true,
        text: "|" + record.text.slice(prefixLength)
    }));

    const originalChars = records.reduce(
        (total, record) => total + record.text.length + record.ending.length, 0
    );

    const encodedChars = header.text.length + header.ending.length +
        suffixes.reduce((total, record) => total + record.text.length + record.ending.length, 0);

    if (originalChars - encodedChars < PREFIX_LIMITS.minSavings) {
        return null;
    }

    return [header, ...suffixes];
}

function createPrefixCompressor({ onGroup } = {}) {
    if (typeof onGroup !== "function") {
        throw new Error("A prefix output group callback is required.");
    }

    const grouper = createPrefixGrouper({
        onCandidate({ records, prefixLength }) {
            const encoded = encodePrefixGroup(records, prefixLength);

            if (encoded) {
                // The header and every suffix form one indivisible
                // group for the downstream output budget.
                onGroup(encoded);
                return;
            }

            for (const record of records) {
                onGroup([escapeLiteral(record)]);
            }
        }
    });

    return grouper;
}

module.exports = {
    PREFIX_LIMITS,
    commonPrefixLength,
    createPrefixGrouper,
    createPrefixCompressor
};