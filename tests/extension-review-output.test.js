const test = require("node:test");
const assert = require("node:assert/strict");
const { createReviewOutput } = require("../ui/extension-menu");

function fixture(copyOperation = async () => ({ ok: true })) {
    const nodes = [];
    const copies = [];

    function createElement(tagName) {
        const listeners = new Map();

        const node = {
            tagName, id: "", style: {}, attributes: {}, children: [],
            value: "", textContent: "", open: false, disabled: false,
            readOnly: false, focused: false,
            setAttribute(name, value) { this.attributes[name] = value; },
            append(...children) { this.children.push(...children); },
            addEventListener(name, callback) { listeners.set(name, callback); },
            showModal() { this.open = true; },
            close() { this.open = false; return this.fire("close"); },
            focus() { this.focused = true; },
            fire(name) { return listeners.get(name)?.(); }
        };

        nodes.push(node);

        return node;
    }

    const document = { body: createElement("body"), createElement };
    const api = {
        async copy(text) {
            copies.push(text);
            return copyOperation(text);
        }
    };

    const present = createReviewOutput(document, api);
    const get = id => nodes.find(node => node.id === id);

    return {
        present, copies, document,
        dialog: get("extensionReviewOutput"), title: get("extensionReviewTitle"),
        output: get("extensionReviewText"), status: get("extensionReviewStatus"),
        copy: get("extensionReviewCopy"), close: get("extensionReviewClose")
    };
}

function review(prompt, mode = "security-audit") {
    return { copied: true, id: "example-tool", mode, prompt };
}

test("Review displays the complete verified prompt as read-only literal text", () => {
    const f = fixture();
    const prompt = "Review this tool.\n<script>ordinary text</script>\n  Exact spacing\n";

    assert.equal(f.dialog.open, false);

    f.present(review(prompt));

    assert.equal(f.dialog.open, true);
    assert.equal(f.output.readOnly, true);
    assert.equal(f.output.value, prompt);
    assert.equal(f.title.textContent, "Tool Review: example-tool (security-audit)");
    assert.equal(f.close.focused, true);
    assert.equal(f.dialog.attributes["aria-labelledby"], f.title.id);
    assert.equal(f.document.body.children.length, 1);
    assert.equal(f.copies.length, 0);
});

test("Copy retains original physical line endings rather than normalized display text", async () => {
    const f = fixture();
    const prompt = "First\r\nSecond\nThird\r";

    f.present(review(prompt, "improvement"));
    f.output.value = prompt.replace(/\r\n|\r/g, "\n");

    await f.copy.fire("click");

    assert.deepEqual(f.copies, [prompt]);
    assert.equal(f.status.textContent, "Review prompt copied.");
    assert.equal(f.copy.disabled, false);
});

test("Clipboard failure leaves the displayed prompt available for retry", async () => {
    let attempts = 0;
    const f = fixture(async () => ++attempts === 1
        ? { ok: false, error: "Fixture clipboard failure." } : { ok: true });

    f.present(review("Retained prompt."));

    await f.copy.fire("click");

    assert.match(f.status.textContent, /Fixture clipboard failure/);
    assert.equal(f.output.value, "Retained prompt.");
    assert.equal(f.copy.disabled, false);

    await f.copy.fire("click");

    assert.equal(f.status.textContent, "Review prompt copied.");
    assert.deepEqual(f.copies, ["Retained prompt.", "Retained prompt."]);
});

test("Pending clipboard copies cannot overwrite a newer Review presentation", async () => {
    let resolve;
    const gate = new Promise(accept => { resolve = accept; });
    const f = fixture(() => gate);

    f.present(review("Earlier prompt."));

    const pending = f.copy.fire("click");

    assert.equal(f.copy.disabled, true);
    await f.copy.fire("click");
    assert.deepEqual(f.copies, ["Earlier prompt."]);

    f.close.fire("click");

    assert.equal(f.dialog.open, false);
    assert.equal(f.output.value, "");

    f.present(review("Newer prompt.", "improvement"));

    resolve({ ok: false, error: "Old clipboard failure." });
    await pending;

    assert.equal(f.dialog.open, true);
    assert.equal(f.output.value, "Newer prompt.");
    assert.equal(f.status.textContent, "Review prompt copied automatically.");
    assert.equal(f.copy.disabled, false);
});

test("Closing Review discards displayed text and prevents copying closed content", async () => {
    const f = fixture();

    f.present(review("Private fixture content."));
    f.close.fire("click");

    assert.equal(f.dialog.open, false);
    assert.equal(f.output.value, "");
    assert.equal(f.title.textContent, "");
    assert.equal(f.status.textContent, "");

    await f.copy.fire("click");

    assert.deepEqual(f.copies, []);
});

test("Review output rejects missing, unsuccessful and unsupported responses", () => {
    const f = fixture();

    for (const result of [
        null, {}, { ...review("Prompt"), copied: false },
        review(" \n "), review(null), review("Prompt", "unsupported")
    ]) {
        assert.throws(() => f.present(result), /missing verified review output/i);
        assert.equal(f.dialog.open, false);
        assert.equal(f.output.value, "");
    }
});