const test = require("node:test");
const assert = require("node:assert/strict");

const { planPublication } = require("../ui/hotfix-publication");
const { projectSources } = require("../ui/highlight-projection");

function generateStrings(maxLength) {
    const result = [""];
    let previous = [""];

    for (let length = 1; length <= maxLength; length++) {
        const next = [];

        for (const prefix of previous) {
            for (const character of ["a", "\r", "\n"]) {
                next.push(prefix + character);
            }
        }

        result.push(...next);
        previous = next;
    }

    return result;
}

test("Representable short fragment combinations preserve exact effective source", () => {
    const values = generateStrings(2);
    let checked = 0;

    for (const prefix of values) {
        for (const suffix of values) {
            for (const raw of values) {
                const original = { prefix, raw, suffix };
                const originalSource = projectSources(original).source;

                for (const replacement of values) {
                    const proposed = projectSources({
                        prefix, raw: replacement, suffix
                    }).source;

                    const result = planPublication(original, proposed);

                    const details = JSON.stringify({ original, proposed });

                    assert.equal(result.ok, true, `${details}: ${result.error}`);
                    assert.equal(result.changed, originalSource !== proposed, details);
                    assert.equal(result.parts.prefix, prefix, details);
                    assert.equal(result.parts.suffix, suffix, details);
                    assert.equal(projectSources(result.parts).source, proposed, details);

                    if (originalSource === proposed) {
                        assert.deepEqual(result.parts, original, details);
                    }

                    checked++;
                }
            }
        }
    }

    assert.equal(checked, 28561);
});