const { normalizeResult } = require("./result");
const { terminationFrom } = require("./adapters/summary-utils");
const { createNodeAdapter } = require("./adapters/node");
const { createJavaScriptAdapter } = require("./adapters/javascript");
const { createPytestAdapter } = require("./adapters/pytest");
const {
    createMavenAdapter, createGradleAdapter, createDotnetAdapter
} = require("./adapters/build");

const DEFAULT_ADAPTERS = Object.freeze([
    createNodeAdapter,
    createJavaScriptAdapter,
    createPytestAdapter,
    createMavenAdapter,
    createGradleAdapter,
    createDotnetAdapter
]);

const DEFAULT_MAX_LINE_LENGTH = 16 * 1024;
const DEFAULT_MAX_RESULTS = 256;

function stripTerminalFormatting(line) {
    return line
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
        .replace(/\r$/, "");
}

function createTestResultDetector({
    adapters = DEFAULT_ADAPTERS,
    maxLineLength = DEFAULT_MAX_LINE_LENGTH,
    maxResults = DEFAULT_MAX_RESULTS
} = {}) {
    const results = [];
    let droppedResults = 0;
    let finished = false;
    let finalResult = null;

    function emit(input) {
        if (results.length >= maxResults) {
            droppedResults++;
            return;
        }

        results.push(normalizeResult(input));
    }

    const instances = adapters.map(create => create({ emit }));

    const streams = new Map([
        ["stdout", { buffer: "", discarding: false }],
        ["stderr", { buffer: "", discarding: false }]
    ]);

    function processLine(raw) {
        const line = stripTerminalFormatting(raw);

        for (const adapter of instances) {
            adapter.line(line);
        }
    }

    function append(stream, text) {
        if (stream.discarding) return;

        if (stream.buffer.length + text.length > maxLineLength) {
            stream.buffer = "";
            stream.discarding = true;
            return;
        }

        stream.buffer += text;
    }

    function endLine(stream) {
        if (!stream.discarding) {
            processLine(stream.buffer);
        }

        stream.buffer = "";
        stream.discarding = false;
    }

    function push(chunk, streamName = "stdout") {
        if (finished || chunk === null || chunk === undefined) return;

        const stream = streams.get(streamName === "stderr" ? "stderr" : "stdout");
        const text = String(chunk);

        let start = 0;

        while (start < text.length) {
            const newline = text.indexOf("\n", start);

            if (newline === -1) {
                append(stream, text.slice(start));
                break;
            }

            append(stream, text.slice(start, newline));
            endLine(stream);

            start = newline + 1;
        }
    }

    function finish(context = {}) {
        if (finished) return finalResult;

        finished = true;

        for (const stream of streams.values()) {
            if (stream.buffer.length || stream.discarding) {
                endLine(stream);
            }
        }

        for (const adapter of instances) {
            adapter.finish?.(context);
        }

        const termination = terminationFrom(context);

        finalResult = Object.freeze({
            results: Object.freeze(results.map(result => {
                if (result.completion === "incomplete" && !result.termination && termination) {
                    return normalizeResult({ ...result, termination });
                }

                return result;
            })),
            droppedResults
        });

        return finalResult;
    }

    return Object.freeze({ push, finish });
}

module.exports = { createTestResultDetector, stripTerminalFormatting };