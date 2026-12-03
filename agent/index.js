const textProcessor = require("./modules/text/processor");
const parser = require("./parser");

const registry = require("./tools/registry");

const tools = Object.freeze(Object.fromEntries(
    registry.toolNames.map(name => [name, require(`./tools/${name}`)])
));

const toolNames = new Set(registry.toolNames);

function parse(input) {
    return parser.parse(input, toolNames);
}

function run({ input, cwd, appVersion, appStartedAt, powerShellVersion, onOutput, onExit, getGitTracking, rootAuthorization, prepareGitTracking, onInputReady, onFileRegistered, nativeInteraction = false }) {
    const parsed = parse(input);

    if (!parsed.ok) return parsed;

    return textProcessor.run({
        input: parsed.modules, cwd, tools, appVersion, appStartedAt, powerShellVersion, onOutput, onExit, getGitTracking, rootAuthorization, prepareGitTracking, onInputReady, onFileRegistered, nativeInteraction
    });
}

module.exports = {
    parse, run, stop: textProcessor.stop,
    getExecutionSnapshot: textProcessor.getExecutionSnapshot,
    requestSkip: textProcessor.requestSkip
};
