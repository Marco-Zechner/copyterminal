(() => {
    const TARGET = "agent-input";

    const ARGUMENTS = Object.freeze({
        read: Object.freeze(["path", "start", "lines"]),
        search: Object.freeze(["path", "query", "regex", "caseSensitive", "linesAround", "maxEntries"]),
        replace: Object.freeze(["path", "count", "expected", "expectedHash", "dryRun", "whitespaceInsensitive"]),
        "overwrite-lines": Object.freeze(["path", "start", "endExclude", "startsWith", "expectedRange", "expectedHash"]),
        patch: Object.freeze(["path", "expectedHash", "dryRun"]),
        echo: Object.freeze([]),
        help: Object.freeze(["tool"])
    });

    const toolNames = Object.freeze(Object.keys(ARGUMENTS));

    const renderOptions = Object.freeze({
        mode: "hotfix",
        target: TARGET,
        toolNames,
        topicNames: Object.freeze([])
    });

    const api = Object.freeze({ TARGET, ARGUMENTS, toolNames, renderOptions });

    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    } else {
        window.HotfixSchema = api;
    }
})();