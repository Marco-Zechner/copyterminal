const tools = Object.freeze({
    read: require("./read"),
    search: require("./search"),
    replace: require("./replace"),
    "overwrite-lines": require("./overwrite-lines"),
    patch: require("./patch"),
    echo: require("./echo"),
    help: require("./help")
});

function getTool(name) {
    if (!Object.hasOwn(tools, name)) {
        throw new Error(`Unsupported Hotfix tool: ${name}`);
    }

    return tools[name];
}

function getToolArguments(module) {
    switch (module.type) {
        case "replace":
            return { ...module.args, oldContent: module.oldContent, newContent: module.newContent };
        case "overwrite-lines":
            return { ...module.args, content: module.value, expectedContent: module.expectedContent };
        case "patch":
            return { ...module.args, content: module.value };
        case "echo":
            return module.value;
        case "read":
        case "search":
        case "help":
            return module.args;
        default:
            throw new Error(`Unsupported Hotfix invocation: ${module.type}`);
    }
}

module.exports = Object.freeze({
    toolNames: Object.freeze(Object.keys(tools)),
    getTool,
    getToolArguments
});