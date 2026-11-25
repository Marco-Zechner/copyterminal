const textProcessor = require("./modules/text/processor");
const parser = require("./parser");

const tools = {
    echo: require("./tools/echo"),
    write: require("./tools/write"),
    read: require("./tools/read"),
    delete: require("./tools/delete"),
    replace: require("./tools/replace"),
    "overwrite-lines": require("./tools/overwrite-lines"),
    patch: require("./tools/patch"),
    pwsh: require("./tools/pwsh"),
    exec: require("./tools/exec"),
    tree: require("./tools/tree"),
    git: require("./tools/git"),
    search: require("./tools/search")
};

const toolNames = new Set(Object.keys(tools));

function parse(input) {
    return parser.parse(input, toolNames);
}

function run({ input, cwd, appVersion, appStartedAt, onOutput, onExit }) {
    const parsed = parse(input);

    if (!parsed.ok) return parsed;

    return textProcessor.run({
        input: parsed.modules, cwd, tools, appVersion, appStartedAt, onOutput, onExit
    });
}

module.exports = { parse, run, stop: textProcessor.stop };
