(() => {
    const INVOCATION_PREFIX = "~~:";
    const START_MARKER = "@agent-" + "start";
    const END_MARKER = "@agent-" + "end";

    const INVALID_MARKER = "@~~:invalid";

    function findInvalidation(source) {
        if (typeof source !== "string" || !source.includes(INVALID_MARKER)) return null;

        for (const line of source.matchAll(/[^\r\n]+/g)) {
            let value = line[0].replace(/^[ \t]+|[ \t]+$/g, "");

            // Accept the same optional structural escapes as boundary
            // markers, even when the rest of the batch is malformed.
            if (value.startsWith("\\")) value = value.slice(1);
            if (value.endsWith("\\")) value = value.slice(0, -1).replace(/[ \t]+$/, "");

            if (value === INVALID_MARKER) {
                return line.index + line[0].indexOf("@");
            }
        }

        return null;
    }

    const api = Object.freeze({
        INVOCATION_PREFIX,
        START_MARKER,
        END_MARKER,
        INVALID_MARKER,
        findInvalidation
    });

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.AgentProtocol = api;
})();