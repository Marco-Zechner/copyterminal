const path = require("node:path");

const RESTRICTION = "Direct ripgrep invocations are not allowed in exec. Use the rg tool, or bash for intentional native ripgrep usage.";

function decodeAnsiC(value) {
    const simple = {
        a: "\x07", b: "\b", e: "\x1b", E: "\x1b",
        f: "\f", n: "\n", r: "\r", t: "\t", v: "\v",
        "\\": "\\", "'": "'", '"': '"', "?": "?"
    };

    let unsupported = false;

    const decoded = value.replace(/\\(?:x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|c[\s\S]|[\s\S])/g, escape => {
        const body = escape.slice(1);

        if (Object.hasOwn(simple, body)) return simple[body];

        if (/^[0-7]{1,3}$/.test(body)) {
            return String.fromCharCode(parseInt(body, 8) & 0xff);
        }

        if (/^x[0-9a-fA-F]+$/.test(body)) {
            return String.fromCharCode(parseInt(body.slice(1), 16));
        }

        if (/^[uU][0-9a-fA-F]+$/.test(body)) {
            const code = parseInt(body.slice(1), 16);

            if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
                unsupported = true;
                return "";
            }

            return String.fromCodePoint(code);
        }

        if (body.startsWith("c") && body.length === 2) {
            const code = body.charCodeAt(1);

            if (code > 0x7f) {
                unsupported = true;
                return "";
            }

            return String.fromCharCode(code === 0x3f ? 0x7f : code & 0x1f);
        }

        // Bash preserves unrecognized ANSI-C escape sequences.
        return escape;
    });

    return unsupported ? null : decoded.split("\0", 1)[0];
}

function decodeParts(parts, doubleQuoted = false) {
    if (!Array.isArray(parts)) return null;

    let value = "";

    for (const part of parts) {
        let decoded;

        switch (part.type) {
            case "Lit":
                if (typeof part.value !== "string") return null;

                decoded = doubleQuoted
                    ? part.value.replace(/\\([$`"\\\n])/g, (_, char) => char === "\n" ? "" : char)
                    : part.value.replace(/\\([\s\S])/g, (_, char) => char === "\n" ? "" : char);

                break;

            case "SglQuoted":
                if (typeof part.value !== "string") return null;

                decoded = part.dollar ? decodeAnsiC(part.value) : part.value;
                break;

            case "DblQuoted":
                if (part.dollar) return null;

                decoded = decodeParts(part.parts, true);
                break;

            default:
                // Parameter expansion, command substitution and other
                // computed words are not statically resolvable.
                return null;
        }

        if (decoded === null) return null;

        value += decoded;
    }

    return value;
}

function staticWord(word) {
    return word?.type === "Word" ? decodeParts(word.parts) : null;
}

function commandOperand(words, index) {
    for (; index < words.length; index++) {
        const value = words[index];

        if (value === "--") return index + 1;
        if (value === null) return -1;

        if (/^-[p]+$/.test(value)) continue;

        // Query options inspect a command instead of executing it.
        if (value.startsWith("-") && value !== "-") return -1;

        return index;
    }

    return -1;
}

function execOperand(words, index) {
    for (; index < words.length; index++) {
        const value = words[index];

        if (value === "--") return index + 1;
        if (value === null) return -1;

        if (/^-[cl]+$/.test(value)) continue;

        if (value === "-a") {
            if (++index >= words.length) return -1;
            continue;
        }

        if (value.startsWith("-") && value !== "-") return -1;

        return index;
    }

    return -1;
}

function envOperand(words, index) {
    let options = true;

    for (; index < words.length; index++) {
        const value = words[index];

        if (value === null) return -1;

        if (options && value === "--") {
            options = false;
            continue;
        }

        if (options) {
            if (["-", "-i", "--ignore-environment"].includes(value)) continue;

            if (["-u", "--unset", "-C", "--chdir"].includes(value)) {
                if (++index >= words.length) return -1;
                continue;
            }

            if (/^--(?:unset|chdir)=/.test(value) || /^-[uC].+/.test(value)) {
                continue;
            }

            if (value.startsWith("-")) return -1;
        }

        if (value.includes("=")) {
            options = false;
            continue;
        }

        return index;
    }

    return -1;
}

function isRipgrepCall(args) {
    if (!Array.isArray(args) || args.length === 0) return false;

    const words = args.map(staticWord);

    let index = 0;

    while (index >= 0 && index < words.length) {
        const name = words[index];

        if (name === null) return false;

        // Linux executable names and path separators are case-sensitive.
        if (path.posix.basename(name) === "rg") return true;

        if (name === "command") {
            index = commandOperand(words, index + 1);
        } else if (name === "exec") {
            index = execOperand(words, index + 1);
        } else if (path.posix.basename(name) === "env") {
            index = envOperand(words, index + 1);
        } else {
            return false;
        }
    }

    return false;
}

async function inspectBashExec(source) {
    const syntax = await import("sh-syntax/sync");

    let ast;

    try {
        ast = syntax.parse(source, {
            variant: syntax.LangVariant.LangBash,
            keepComments: false
        });
    } catch (error) {
        throw new Error(`Bash exec syntax validation failed: ${error.message}`);
    }

    let prohibited = false;

    syntax.walk(ast, node => {
        if (node.type === "CallExpr" && isRipgrepCall(node.args)) {
            prohibited = true;
        }
    });

    if (prohibited) throw new Error(RESTRICTION);
}

module.exports = { RESTRICTION, inspectBashExec };