const { parseHotfix } = require("../parser");

const { TARGET, ARGUMENTS } = require("./schema");

function diagnostic(source, module, message) {
    const startOffset = module?.sourceStart ?? 0;
    const endOffset = module?.sourceEnd ?? startOffset;
    const lines = source.slice(0, startOffset).split(/\r\n|\r|\n/);

    return {
        ok: false,
        error: message,
        code: "HOTFIX_INVALID",
        line: lines.length,
        column: Array.from(lines.at(-1)).length + 1,
        startOffset,
        endOffset,
        cleanedInput: source
    };
}

function parse(source) {
    const result = parseHotfix(source);

    if (!result.ok) return result;

    const first = result.modules[0];
    const last = result.modules.at(-1);
    const openingLine = /[^\r\n]+(?:\r\n|\r|\n)?$/.exec(first.value);

    if (!openingLine || first.value.slice(0, openingLine.index).trim()) {
        return diagnostic(source, first, "Unexpected content before the Hotfix opening marker.");
    }

    const closingLine = /^[^\r\n]*(?:\r\n|\r|\n)?/.exec(last.value)[0];

    if (last.value.slice(closingLine.length).trim()) {
        return diagnostic(source, last, "Unexpected content after the Hotfix closing marker.");
    }

    for (const module of result.modules.slice(1, -1)) {
        if (module.type === "section") continue;

        if (!Object.hasOwn(ARGUMENTS, module.type)) {
            return diagnostic(source, module, "Unsupported or unrecognized Hotfix content.");
        }

        const args = module.args ?? {};
        const allowed = ARGUMENTS[module.type];
        const unsupported = Object.keys(args).filter(key => !allowed.includes(key));

        if (unsupported.length) {
            return diagnostic(source, module, `Unsupported ${module.type} argument: ${unsupported.join(", ")}.`);
        }

        if (allowed.includes("path") && args.path !== TARGET) {
            return diagnostic(source, module, `Hotfix requires path="${TARGET}". Filesystem paths are forbidden.`);
        }
    }

    return result;
}

module.exports = { parse, TARGET };