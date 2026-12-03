const test = require("node:test");
const assert = require("node:assert/strict");

const {
    normalizeRgArgs, buildRgArguments, MAX_CONTEXT
} = require("../agent/tools/rg/arguments");

function normalize(overrides = {}) {
    return normalizeRgArgs({
        path: ".", pattern: "hello", ...overrides
    });
}

test("Ripgrep requires explicit path and pattern arguments", () => {
    for (const args of [
        {}, { pattern: "hello" }, { path: "." },
        { path: "", pattern: "hello" },
        { path: " ", pattern: "hello" },
        { path: ".", pattern: "" },
        { path: ".", pattern: null },
        { path: 42, pattern: "hello" }
    ]) {
        assert.throws(() => normalizeRgArgs(args), /rg requires/);
    }
});

test("Ripgrep rejects stdin as its search target", () => {
    for (const path of ["-", " -", "- ", " - "]) {
        assert.throws(() => normalize({ path }), /does not accept stdin/);
    }
});

test("Ripgrep rejects multiline arguments and NUL characters", () => {
    for (const name of ["path", "pattern"]) {
        for (const value of ["a\nb", "a\rb", "a\0b"]) {
            assert.throws(() => normalize({ [name]: value }), /single-line/);
        }
    }
});

test("Ripgrep defaults are explicit and deterministic", () => {
    const result = normalize();

    assert.deepEqual(result, {
        path: ".", pattern: "hello", context: 0, globs: [],
        caseSensitive: true, fixedStrings: false,
        hidden: false, noIgnore: false
    });

    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.globs), true);
});

test("Whitespace-only search patterns retain their literal meaning", () => {
    assert.equal(normalize({ pattern: "  " }).pattern, "  ");
});

test("Ripgrep preserves search patterns and paths exactly", () => {
    const pattern = String.raw`class\s+Mesh|a=b|"quoted"`;
    const path = String.raw`src\directory with spaces`;

    const result = normalize({ pattern, path });

    assert.equal(result.pattern, pattern);
    assert.equal(result.path, path);
});

test("Ripgrep rejects unsupported and inherited required arguments", () => {
    for (const name of ["command", "args", "shell", "stdin", "flags", "cwd", "__proto__"]) {
        const value = { path: ".", pattern: "hello" };

        Object.defineProperty(value, name, {
            value: "unexpected", enumerable: true
        });

        assert.throws(() => normalizeRgArgs(value), /Unknown rg argument/);
    }

    assert.throws(() => normalizeRgArgs(
        Object.create({ path: ".", pattern: "hello" })
    ), /requires/);
});

test("Ripgrep accepts only explicit boolean values", () => {
    for (const name of ["caseSensitive", "fixedStrings", "hidden", "noIgnore"]) {
        for (const value of [true, "true"]) {
            assert.equal(normalize({ [name]: value })[name], true);
        }

        for (const value of [false, "false"]) {
            assert.equal(normalize({ [name]: value })[name], false);
        }

        for (const value of [1, 0, "yes", "FALSE", "", null, undefined]) {
            assert.throws(() => normalize({ [name]: value }), /true or false/);
        }
    }
});

test("Ripgrep context accepts bounded nonnegative integers", () => {
    for (const value of [0, "0", 6, "6", MAX_CONTEXT, String(MAX_CONTEXT)]) {
        assert.equal(normalize({ context: value }).context, Number(value));
    }

    for (const value of [-1, "-1", 1.5, "1.5", "1e2", "0x10", "",
        " ", null, true, Infinity, NaN, MAX_CONTEXT + 1]) {
        assert.throws(() => normalize({ context: value }), /context must be an integer/);
    }
});

test("Ripgrep accepts multiple JSON glob expressions", () => {
    const globs = ["*.h", "*.cpp", "!generated/**", "name with spaces.*"];

    assert.deepEqual(normalize({ globs: JSON.stringify(globs) }).globs, globs);
    assert.deepEqual(normalize({ globs: "[]" }).globs, []);
});

test("Ripgrep rejects invalid JSON glob expressions", () => {
    for (const globs of [
        "", "*.cpp", "null", "{}", '"*.cpp"', "[1]", '[""]',
        '["a\\nb"]', '["a\\rb"]', '["a\\u0000b"]', ["*.cpp"]
    ]) {
        assert.throws(() => normalize({ globs }), /globs must be a JSON array/);
    }
});

test("Ripgrep builds an explicitly targeted native argument vector", () => {
    const options = normalize({
        pattern: "class Mesh|struct Mesh",
        context: "6",
        globs: '["*.h","*.cpp"]',
        caseSensitive: "false",
        fixedStrings: "true",
        hidden: "true",
        noIgnore: "true"
    });

    const target = String.raw`C:\DevProjects\Example\src`;

    assert.deepEqual(buildRgArguments(options, target), [
        "--no-config", "--color=never", "--line-number",
        "--with-filename", "--no-heading", "--ignore-case",
        "--context=6", "--fixed-strings", "--hidden", "--no-ignore",
        "--glob=*.h", "--glob=*.cpp",
        "--regexp=class Mesh|struct Mesh", "--", target
    ]);
});

test("Leading dashes and shell metacharacters remain argument data", () => {
    const pattern = '-x; Write-Output "unexpected" | other';
    const glob = "--pre=unexpected";
    const target = String.raw`C:\Project with spaces\--help`;

    const options = normalize({
        pattern, globs: JSON.stringify([glob])
    });

    const args = buildRgArguments(options, target);

    assert.deepEqual(args.slice(-4), [
        `--glob=${glob}`, `--regexp=${pattern}`, "--", target
    ]);

    assert.ok(!args.includes("--pre=unexpected"));
    assert.ok(!args.includes("--help"));
});

test("Ripgrep does not add optional switches by default", () => {
    const args = buildRgArguments(normalize(), "project");

    for (const flag of ["--hidden", "--no-ignore", "--fixed-strings", "--ignore-case"]) {
        assert.equal(args.includes(flag), false);
    }

    assert.ok(args.includes("--case-sensitive"));
    assert.deepEqual(args.slice(-3), ["--regexp=hello", "--", "project"]);
});

test("Ripgrep argument construction rejects invalid filesystem targets", () => {
    for (const target of [undefined, null, "", " ", "-", " - ", "a\nb", "a\0b"]) {
        assert.throws(() => buildRgArguments(normalize(), target),
            /validated filesystem search path/);
    }
});

test("Ripgrep rejects invalid argument containers", () => {
    for (const value of [null, undefined, [], "hello", 42]) {
        assert.throws(() => normalizeRgArgs(value), /must be an object/);
    }
});