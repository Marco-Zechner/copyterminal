function createLineMatcher(query, regexMode, caseSensitive) {
    const regex = regexMode ? new RegExp(query, caseSensitive ? "u" : "iu") : null;
    const normalizedQuery = caseSensitive ? query : query.toLowerCase();

    return function matches(line) {
        if (regex) return regex.test(line);
        return (caseSensitive ? line : line.toLowerCase()).includes(normalizedQuery);
    };
}

function scanMatchingLines(lines, matches, linesAround, maxEntries, checkpoint, onMatch) {
    let count = 0;

    for (let i = 0; i < lines.length; i++) {
        if (i % 256 === 0) checkpoint();

        if (!matches(lines[i])) continue;

        count++;

        const from = Math.max(0, i - linesAround);
        const to = Math.min(lines.length - 1, i + linesAround);

        onMatch({
            line: i + 1,
            lines: lines.slice(from, to + 1),
            from: from + 1,
            matchIndex: i - from
        });

        if (count >= maxEntries) break;
    }

    checkpoint();

    return count;
}

module.exports = { createLineMatcher, scanMatchingLines };