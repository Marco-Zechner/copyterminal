const test = require("node:test");
const assert = require("node:assert/strict");

const { tokenizeHeader } = require("../ui/agent-highlight");

function flatten(value) {
    if (typeof value === "string") return value;

    if (Array.isArray(value)) return value.map(flatten).join("");

    return flatten(value.content);
}

test("Root paths retain all literal Windows separators during highlighting", () => {
    for (const type of ["verify-root", "switch-root"]) {
        for (const directory of [
            "C:\\DevProjects\\Project with spaces\\",
            "\\\\server\\share\\directory\\",
            "D:/Projects/example/"
        ]) {
            const source = `  ~~:${type.toUpperCase()}  "${directory}"  `;
            const header = tokenizeHeader(source);

            assert.equal(header.type, type);
            assert.equal(header.args.path, directory);
            assert.equal(flatten(header.tokens), source);

            const quoted = header.tokens.find(token => token.type === "string");

            assert.equal(flatten(quoted), `"${directory}"`);
        }
    }
});

test("Malformed root invocations retain exact source without inventing arguments", () => {
    for (const source of [
        '~~:switch-root "C:\\Folder',
        '~~:verify-root "C:\\Folder" "D:\\Other"',
        '~~:switch-root path="C:\\Folder"',
        "~~:verify-root",
        "~~:allowed-roots grant=true"
    ]) {
        const header = tokenizeHeader(source);

        assert.equal(flatten(header.tokens), source);
        assert.deepEqual(header.args, {});
    }
});