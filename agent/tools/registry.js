(() => {
    const toolNames = Object.freeze([
        "echo",
        "write",
        "read",
        "delete",
        "replace",
        "overwrite-lines",
        "patch",
        "pwsh",
        "bash",
        "exec",
        "tree",
        "git",
        "search",
        "rg",
        "help",
        "verify-root",
        "switch-root",
        "allowed-roots",
        "copy-file",
        "extensions"
    ]);

    // Documentation-only topics are deliberately not registered
    // as executable tools.
    const topicNames = Object.freeze(["section", "compression"]);

    const documentation = Object.freeze({
        ...Object.fromEntries(toolNames.map(name => [name, `${name}/help.md`])),
        section: "section/help.md",
        compression: "section/compression.md"
    });

    const api = Object.freeze({ toolNames, topicNames, documentation });

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.AgentToolRegistry = api;
})();