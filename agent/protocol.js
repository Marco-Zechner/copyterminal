(() => {
    const INVOCATION_PREFIX = "~~:";
    const START_MARKER = "@agent-" + "start";
    const END_MARKER = "@agent-" + "end";

    const api = Object.freeze({
        INVOCATION_PREFIX,
        START_MARKER,
        END_MARKER
    });

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.AgentProtocol = api;
})();