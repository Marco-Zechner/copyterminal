const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { applyChanges } = require("../ui/agent-source");

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function createElement(tagName = "div") {
    return {
        tagName,
        className: "",
        children: [],
        open: false,
        scrollTop: 0,
        clientWidth: 430,
        hidden: false,
        dataset: {},
        attributes: {},
        listeners: {},
        style: {
            setProperty(name, value) { this[name] = value; }
        },

        setAttribute(name, value) {
            this.attributes[name] = value;
        },

        addEventListener(name, callback) {
            this.listeners[name] = callback;
        },

        focus() { this.focused = true; },
        scrollIntoView() { this.scrolledIntoView = true; },

        querySelector(selector) {
            function visit(element) {
                for (const child of element.children) {
                    if (child.className.split(/\s+/).includes(selector.slice(1))) return child;

                    const match = visit(child);

                    if (match) return match;
                }

                return null;
            }

            return visit(this);
        },

        append(...children) {
            this.children.push(...children);
        },

        replaceChildren(...children) {
            this.children = children;
        },

        querySelectorAll(selector) {
            const result = [];

            function visit(element) {
                for (const child of element.children) {
                    if (child.tagName === selector) result.push(child);
                    visit(child);
                }
            }

            visit(this);

            return result;
        }
    };
}

function fixture() {
    const container = createElement();
    const forms = [];
    const detached = [];

    function createForm(module, normalize = value => value) {
        const element = createElement();
        const textarea = createElement("textarea");

        const content = createElement();
        content.className = "agent-module-content";
        content.hidden = true;

        content.append(textarea);
        element.append(content);

        const form = {
            element,
            textarea,
            value: normalize(clone(module)),
            getModule: () => clone(form.value),
            getValue: () => form.value.value
        };

        forms.push(form);

        return form;
    }

    const window = {
        AgentModuleUI: {
            raw: { render: value => createForm({ type: "unknown", value }) },
            text: { render: value => createForm({ type: "text", value }) }
        },

        AgentToolUI: {
            echo: { render: module => createForm({ type: "echo", value: module.value }) },
            exec: { render: module => createForm({ type: "exec", value: module.value }) },
            tree: {
                render: module => createForm({ type: "tree", args: module.args }, value => ({
                    ...value,
                    args: { ...value.args, all: value.args.all === "true" || value.args.all === true }
                }))
            }
        },

        LineEditor: {
            detach: textarea => detached.push(textarea)
        }
    };

    const document = {
        getElementById: id => id === "agentInputArea" ? container : null,
        createElement
    };

    const context = vm.createContext({ window, document });

    for (const file of ["grid-ui.js", "ui.js"]) {
        const source = fs.readFileSync(path.join(__dirname, "../agent", file), "utf8");
        vm.runInContext(source, context);
    }

    return { ui: window.AgentUI, grid: window.AgentGridUI, container, forms, detached };
}

function echo(value, sourceStart = 0) {
    return {
        type: "echo",
        value,
        sourceStart,
        sourceEnd: sourceStart + "~~:echo ".length + value.length
    };
}

test("Grid divider supports keyboard resizing and retains its proportion", () => {
    const { ui, container } = fixture();

    ui.loadModules([echo("first"), echo("second")], "grid");

    const divider = container.querySelector(".agent-grid-divider");
    const root = container.querySelector(".agent-grid-layout");

    assert.equal(divider.attributes["aria-valuenow"], "43");

    function key(key, shiftKey = false) {
        let prevented = false;

        divider.listeners.keydown({
            key, shiftKey,
            preventDefault() { prevented = true; }
        });

        assert.equal(prevented, true);
    }

    key("ArrowDown");
    assert.equal(divider.attributes["aria-valuenow"], "48");
    assert.equal(root.style["--agent-grid-top"], "48fr");

    key("End");
    assert.equal(divider.attributes["aria-valuenow"], "85");

    key("ArrowDown");
    assert.equal(divider.attributes["aria-valuenow"], "85");

    key("Home");
    assert.equal(divider.attributes["aria-valuenow"], "15");

    key("ArrowDown", true);
    assert.equal(divider.attributes["aria-valuenow"], "25");

    ui.setPresentation("tools");
    ui.setPresentation("grid");

    const restored = container.querySelector(".agent-grid-divider");

    assert.equal(restored.attributes["aria-valuenow"], "25");
});

test("Rebasing serialized boolean arguments does not unnecessarily recreate forms", () => {
    const { ui, forms, detached } = fixture();

    const original = {
        type: "tree",
        args: { path: ".", all: "true" },
        sourceStart: 0,
        sourceEnd: 24
    };

    ui.loadModules([original]);

    forms[0].value.args.all = false;

    const reparsed = {
        ...original,
        args: { path: ".", all: "false" }
    };

    assert.equal(ui.rebaseModules([reparsed]), true);
    assert.equal(forms.length, 1);
    assert.equal(detached.length, 0);
    assert.equal(ui.getChanges().length, 0);
});

test("Loading history replaces live module records and restores Grid selection", () => {
    const { ui, forms, detached } = fixture();

    ui.loadModules([echo("live first"), echo("live second")], "tools");
    forms[0].value.value = "unsaved live edit";

    const historical = [
        echo("historical first"),
        echo("historical second"),
        echo("historical third")
    ];

    ui.loadModules(historical, "grid", 2);

    assert.equal(ui.getPresentation(), "grid");
    assert.equal(ui.getSelection(), 2);
    assert.equal(forms.length, 3);
    assert.equal(detached.length, 2);
    assert.equal(ui.getChanges().length, 0);
    assert.equal(ui.getInput()[0].value, "historical first");
    assert.equal(ui.getInput()[2].value, "historical third");
    assert.equal(forms[2].value.value, "historical third");
});

test("History restoration clamps a selection outside the loaded module sequence", () => {
    const { ui, forms } = fixture();

    ui.loadModules([echo("first"), echo("second")], "grid", 200);

    assert.equal(ui.getSelection(), 1);
    assert.equal(forms.length, 1);

    ui.loadModules([echo("first")], "grid", -1);

    assert.equal(ui.getSelection(), 0);

    ui.loadModules([], "grid", 200);

    assert.equal(ui.getSelection(), -1);
    assert.equal(ui.getInput().length, 0);
});

test("Grid remembers a separate editor scroll position for each visited module", () => {
    const { ui, container } = fixture();

    ui.loadModules([echo("first"), echo("second")], "grid");

    const body = container.querySelector(".agent-grid-editor-body");

    body.scrollTop = 123;
    body.scrollLeft = 17;

    ui.selectModule(1);

    assert.equal(body.scrollTop, 0);
    assert.equal(body.scrollLeft, 0);

    body.scrollTop = 456;
    body.scrollLeft = 29;

    ui.selectModule(0);

    assert.equal(body.scrollTop, 123);
    assert.equal(body.scrollLeft, 17);

    ui.selectModule(1);

    assert.equal(body.scrollTop, 456);
    assert.equal(body.scrollLeft, 29);
});

test("Grid restores editor scrolling after switching through Tools", () => {
    const { ui, container } = fixture();

    ui.loadModules([echo("first"), echo("second")], "grid", 1);

    const originalBody = container.querySelector(".agent-grid-editor-body");

    originalBody.scrollTop = 250;

    ui.setPresentation("tools");
    ui.setPresentation("grid");

    const restoredBody = container.querySelector(".agent-grid-editor-body");

    assert.notEqual(restoredBody, originalBody);
    assert.equal(ui.getSelection(), 1);
    assert.equal(restoredBody.scrollTop, 250);
});

test("Grid resizes the sequence when the available column count changes", () => {
    const { ui, grid } = fixture();

    const records = Array.from({ length: 10 }, (_, index) => ({
        original: echo(String(index))
    }));

    const view = grid.create({
        records,
        getForm: () => createElement()
    });

    const viewport = view.element.querySelector(".agent-grid-viewport");
    const sequence = view.element.querySelector(".agent-grid-sequence");

    assert.equal(view.getColumns(), 3);

    viewport.clientWidth = 280;

    view.resize();

    assert.equal(view.getColumns(), 2);
    assert.equal(sequence.children[1].children[1].dataset.continuation, "true");
    assert.equal(sequence.children[2].children[1].dataset.continuation, "false");

    viewport.clientWidth = 100;

    view.resize();

    assert.equal(view.getColumns(), 1);
    assert.equal(sequence.children[0].children[1].dataset.continuation, "true");
    assert.equal(sequence.children[9].children[1].hidden, true);

    view.destroy();
});

test("Entering Grid directly from parsed Raw input creates only one form", () => {
    const { ui, forms } = fixture();
    const modules = Array.from({ length: 500 }, (_, index) => echo(`command-${index}`));

    assert.equal(ui.rebaseModules(modules, "grid"), false);
    assert.equal(ui.getPresentation(), "grid");
    assert.equal(ui.getInput().length, 500);
    assert.equal(ui.getChanges().length, 0);
    assert.equal(forms.length, 1);
});

test("Rebasing compatible Raw input into Grid preserves selected module and editor", () => {
    const { ui, forms } = fixture();
    const first = echo("first");
    const second = echo("second", 14);

    ui.loadModules([first, second]);
    ui.selectModule(1);

    forms[1].value.value = "edited second";

    const reparsed = [clone(first), echo("edited second", 14)];

    assert.equal(ui.rebaseModules(reparsed, "grid"), true);
    assert.equal(ui.getPresentation(), "grid");
    assert.equal(ui.getSelection(), 1);
    assert.equal(forms.length, 2);
    assert.equal(ui.getChanges().length, 0);
    assert.equal(ui.getInput()[1], reparsed[1]);
});

test("The most recently focused Tools form becomes the selected Grid module", () => {
    const { ui, forms } = fixture();

    ui.loadModules([echo("first"), echo("second"), echo("third")]);

    forms[2].element.listeners.focusin();

    assert.equal(ui.getSelection(), 2);

    ui.setPresentation("grid");

    assert.equal(ui.getSelection(), 2);
    assert.equal(forms.length, 3);
});

test("An incompatible Raw source change rebuilds only the selected Grid form", () => {
    const { ui, forms, detached } = fixture();

    ui.loadModules([echo("first"), echo("second")]);
    ui.selectModule(1);

    const next = [echo("new first"), echo("new second"), echo("new third")];

    assert.equal(ui.rebaseModules(next, "grid"), false);
    assert.equal(ui.getPresentation(), "grid");
    assert.equal(ui.getSelection(), 1);
    assert.equal(forms.length, 3);
    assert.equal(detached.length, 2);
    assert.equal(ui.getChanges().length, 0);
    assert.equal(ui.getInput()[1], next[1]);
});

test("Grid edits survive a Raw serialization and Tools reparse", () => {
    const { ui, forms, detached } = fixture();

    const prefix = "@agent-start\n";
    const suffix = "\n@agent-end";
    const first = echo("first", prefix.length);
    const second = echo("second", first.sourceEnd + 1);

    const parts = {
        prefix: "",
        raw: prefix + "~~:echo first\n~~:echo second" + suffix,
        suffix: ""
    };

    ui.rebaseModules([first, second], "grid");

    forms[0].value.value = "edited first";

    ui.selectModule(1);

    forms[1].value.value = "edited second";

    const updated = applyChanges(parts, ui.getChanges());

    assert.equal(updated.raw, prefix + "~~:echo edited first\n~~:echo edited second" + suffix);

    const nextFirst = echo("edited first", prefix.length);
    const nextSecond = echo("edited second", nextFirst.sourceEnd + 1);

    assert.equal(ui.rebaseModules([nextFirst, nextSecond], "tools"), true);
    assert.equal(ui.getChanges().length, 0);
    assert.equal(detached.length, 0);
    assert.equal(forms.length, 2);

    forms[1].value.value = "edited again";

    const final = applyChanges(updated, ui.getChanges());

    assert.equal(final.raw, prefix + "~~:echo edited first\n~~:echo edited again" + suffix);

    ui.setPresentation("grid");

    assert.equal(ui.getSelection(), 1);
    assert.equal(ui.getInput()[1].value, "edited again");
});

test("Grid creates only the initially selected module form", () => {
    const { ui, forms } = fixture();
    const modules = Array.from({ length: 500 }, (_, index) => echo(`command-${index}`));

    ui.setPresentation("grid");
    ui.loadModules(modules);

    assert.equal(forms.length, 1);
    assert.equal(ui.getSelection(), 0);
    assert.equal(ui.getInput().length, 500);
    assert.equal(ui.getChanges().length, 0);
});

test("Selecting another Grid block retains edited forms", () => {
    const { ui, forms } = fixture();

    ui.setPresentation("grid");
    ui.loadModules([echo("first"), echo("second", 14)]);

    forms[0].value.value = "edited first";

    assert.equal(ui.selectModule(1), true);

    forms[1].value.value = "edited second";

    assert.equal(ui.selectModule(0), true);
    assert.equal(forms.length, 2);

    assert.equal(ui.getInput()[0].value, "edited first");
    assert.equal(ui.getInput()[1].value, "edited second");
    assert.equal(ui.getChanges().length, 2);
});

test("Grid and Tools share the same forms and preserve Tools expansion", () => {
    const { ui, forms, container } = fixture();

    ui.loadModules([echo("first"), echo("second", 14)]);

    const first = forms[0].element;
    const second = forms[1].element;
    const firstContent = first.querySelector(".agent-module-content");
    const secondContent = second.querySelector(".agent-module-content");

    firstContent.hidden = true;
    secondContent.hidden = false;

    ui.setPresentation("grid");

    assert.equal(firstContent.hidden, false);

    ui.selectModule(1);

    assert.equal(firstContent.hidden, true);
    assert.equal(secondContent.hidden, false);

    forms[1].value.value = "edited";

    ui.setPresentation("tools");

    assert.equal(forms.length, 2);
    assert.equal(container.children[0], first);
    assert.equal(container.children[1], second);
    assert.equal(firstContent.hidden, true);
    assert.equal(secondContent.hidden, false);

    assert.equal(ui.getInput()[1].value, "edited");

    ui.setPresentation("grid");

    assert.equal(ui.getSelection(), 1);
    assert.equal(forms.length, 2);
});

test("Grid source rebasing preserves selection and lazy forms", () => {
    const { ui, forms } = fixture();

    ui.setPresentation("grid");
    ui.loadModules([echo("a"), echo("b", 10), echo("c", 20)]);
    ui.selectModule(2);

    forms[1].value.value = "edited";

    assert.equal(ui.rebaseModules([echo("a"), echo("b", 10), echo("edited", 20)]), true);

    assert.equal(ui.getSelection(), 2);
    assert.equal(forms.length, 2);
    assert.equal(ui.getChanges().length, 0);
    assert.equal(ui.getInput()[2].value, "edited");
});

test("Grid displays all module types in source order", () => {
    const { ui, container } = fixture();

    ui.setPresentation("grid");
    ui.loadModules([
        { type: "text", value: "@agent-start\n" },
        echo("hello"),
        { type: "unknown", value: "unknown block" },
        { type: "text", value: "@agent-end" }
    ]);

    const sequence = container.querySelector(".agent-grid-sequence");

    assert.deepEqual(sequence.children.map(cell => cell.children[0].dataset.moduleType), [
        "text", "echo", "unknown", "text"
    ]);

    assert.equal(sequence.children[0].children[0].dataset.selected, "true");
    assert.equal(sequence.children[3].children[1].hidden, true);

    ui.selectModule(2);

    assert.equal(sequence.children[0].children[0].dataset.selected, "false");
    assert.equal(sequence.children[2].children[0].dataset.selected, "true");
    assert.equal(sequence.children[2].children[0].tabIndex, 0);
});

test("Grid keyboard navigation follows responsive row and column boundaries", () => {
    const { ui, grid, container } = fixture();

    assert.equal(grid.columnCount(100), 1);
    assert.equal(grid.columnCount(134), 1);
    assert.equal(grid.columnCount(273), 1);
    assert.equal(grid.columnCount(274), 2);
    assert.equal(grid.columnCount(430), 3);

    assert.equal(grid.navigationTarget(2, "ArrowDown", 3, 10), 5);
    assert.equal(grid.navigationTarget(0, "ArrowLeft", 3, 10), 0);
    assert.equal(grid.navigationTarget(9, "ArrowRight", 3, 10), 9);
    assert.equal(grid.navigationTarget(5, "Home", 3, 10), 0);
    assert.equal(grid.navigationTarget(5, "End", 3, 10), 9);
    assert.equal(grid.navigationTarget(5, "Tab", 3, 10), null);

    ui.setPresentation("grid");
    ui.loadModules(Array.from({ length: 7 }, (_, index) => echo(String(index))));

    const sequence = container.querySelector(".agent-grid-sequence");

    assert.equal(sequence.style["--agent-grid-columns"], "3");
    assert.equal(sequence.children[2].children[1].dataset.continuation, "true");

    const button = sequence.children[0].children[0];
    let prevented = false;

    button.listeners.keydown({
        key: "ArrowDown",
        preventDefault() { prevented = true; }
    });

    assert.equal(prevented, true);
    assert.equal(ui.getSelection(), 3);
    assert.equal(sequence.children[3].children[0].focused, true);
    assert.equal(sequence.children[3].children[0].scrolledIntoView, true);
});

test("Clearing Grid disposes all visited forms, including detached forms", () => {
    const { ui, forms, detached } = fixture();

    ui.setPresentation("grid");
    ui.loadModules([echo("first"), echo("second"), echo("third")]);

    ui.selectModule(1);

    assert.equal(forms.length, 2);

    ui.clear();

    assert.equal(detached.length, 2);
    assert.ok(detached.includes(forms[0].textarea));
    assert.ok(detached.includes(forms[1].textarea));
    assert.equal(ui.getSelection(), -1);
    assert.equal(ui.getInput().length, 0);
    assert.equal(ui.selectModule(0), false);
});

test("Initial form normalization does not modify the original module", () => {
    const { ui, forms } = fixture();

    const module = {
        type: "tree",
        args: { path: ".", all: "true" },
        sourceStart: 0,
        sourceEnd: 24
    };

    ui.loadModules([module]);

    assert.equal(forms[0].value.args.all, true);
    assert.equal(ui.getChanges().length, 0);
    assert.equal(ui.getInput()[0], module);
    assert.equal(ui.getInput()[0].args.all, "true");
});

test("Reparsing unchanged modules keeps existing form and editor instances", () => {
    const { ui, container, forms, detached } = fixture();

    const originals = [echo("first"), echo("second", 14)];

    ui.loadModules(originals);

    const elements = [...container.children];

    elements[0].open = true;
    elements[1].open = true;
    forms[0].textarea.scrollTop = 42;
    forms[1].textarea.scrollTop = 83;
    forms[1].textarea.selectionStart = 2;

    const reparsed = clone(originals);

    assert.equal(ui.rebaseModules(reparsed), true);
    assert.equal(forms.length, 2);
    assert.equal(detached.length, 0);

    assert.equal(container.children[0], elements[0]);
    assert.equal(container.children[1], elements[1]);

    assert.equal(elements[0].open, true);
    assert.equal(elements[1].open, true);
    assert.equal(forms[0].textarea.scrollTop, 42);
    assert.equal(forms[1].textarea.scrollTop, 83);
    assert.equal(forms[1].textarea.selectionStart, 2);

    assert.equal(ui.getChanges().length, 0);
    assert.equal(ui.getInput()[0], reparsed[0]);
});

test("Rebasing an edited module refreshes the source and editing baseline", () => {
    const { ui, forms, detached } = fixture();

    ui.loadModules([echo("before")]);

    forms[0].value.value = "after";

    assert.equal(ui.getChanges().length, 1);

    const reparsed = echo("after");

    assert.equal(ui.rebaseModules([reparsed]), true);
    assert.equal(forms.length, 1);
    assert.equal(detached.length, 0);
    assert.equal(ui.getChanges().length, 0);

    forms[0].value.value = "edited again";

    const [change] = ui.getChanges();

    assert.equal(change.original, reparsed);
    assert.equal(change.updated.value, "edited again");
});

test("Following modules receive updated source ranges after an earlier edit", () => {
    const { ui, forms } = fixture();

    const prefix = "@agent-start\n";
    const suffix = "\n@agent-end";
    const first = echo("a", prefix.length);
    const second = echo("b", first.sourceEnd + 1);

    ui.loadModules([first, second]);

    forms[0].value.value = "a longer first command";

    const originalParts = {
        prefix: "",
        raw: prefix + "~~:echo a\n~~:echo b" + suffix,
        suffix: ""
    };

    const updatedParts = applyChanges(originalParts, ui.getChanges());
    const nextFirst = echo("a longer first command", prefix.length);
    const nextSecond = echo("b", nextFirst.sourceEnd + 1);

    assert.equal(ui.rebaseModules([nextFirst, nextSecond]), true);

    forms[1].value.value = "new second command";

    const changes = ui.getChanges();

    assert.equal(changes.length, 1);
    assert.equal(changes[0].original, nextSecond);

    const finalParts = applyChanges(updatedParts, changes);

    assert.equal(finalParts.raw, prefix + "~~:echo a longer first command\n~~:echo new second command" + suffix);
    assert.equal(forms.length, 2);
});

test("Rebase preserves normalized controls without introducing new source changes", () => {
    const { ui, forms } = fixture();

    const original = {
        type: "tree",
        args: { path: ".", all: "true" },
        sourceStart: 0,
        sourceEnd: 24
    };

    ui.loadModules([original]);

    const reparsed = {
        ...original,
        args: { all: "true", path: "." }
    };

    assert.equal(ui.rebaseModules([reparsed]), true);
    assert.equal(forms[0].value.args.all, true);
    assert.equal(ui.getChanges().length, 0);
    assert.equal(ui.getInput()[0], reparsed);
});

test("A changed module structure safely replaces incompatible forms", () => {
    const { ui, forms, detached, container } = fixture();

    ui.loadModules([echo("first")]);

    const oldElement = container.children[0];
    const oldTextarea = forms[0].textarea;

    assert.equal(ui.rebaseModules([echo("first"), echo("second", 14)]), false);

    assert.equal(container.children.length, 2);
    assert.notEqual(container.children[0], oldElement);
    assert.ok(detached.includes(oldTextarea));
    assert.equal(ui.getChanges().length, 0);
});

test("Changed module types do not reuse incompatible editors", () => {
    const { ui, forms, detached } = fixture();

    ui.loadModules([echo("example")]);

    assert.equal(ui.rebaseModules([{
        type: "exec",
        value: "example",
        sourceStart: 0,
        sourceEnd: 15
    }]), false);

    assert.equal(forms.length, 2);
    assert.equal(detached.length, 1);
    assert.equal(ui.getInput()[0].type, "exec");
});

test("Disposal includes forms that are no longer in the visible container", () => {
    const { ui, container, forms, detached } = fixture();

    ui.loadModules([echo("first"), echo("second", 14)]);

    container.replaceChildren(forms[1].element);

    ui.clear();

    assert.equal(detached.length, 2);
    assert.ok(detached.includes(forms[0].textarea));
    assert.ok(detached.includes(forms[1].textarea));
    assert.equal(ui.getInput().length, 0);
});

test("Text and unknown module edits retain their original source identities", () => {
    const { ui, forms } = fixture();

    const text = { type: "text", value: "Original text", sourceStart: 0, sourceEnd: 13 };
    const unknown = { type: "unknown", value: "Unknown content", sourceStart: 13, sourceEnd: 28 };

    ui.loadModules([text, unknown]);

    forms[0].value.value = "Edited text";
    forms[1].value.value = "Edited unknown content";

    const changes = ui.getChanges();

    assert.equal(changes.length, 2);
    assert.equal(changes[0].original, text);
    assert.equal(changes[1].original, unknown);

    assert.equal(changes[0].updated.type, "text");
    assert.equal(changes[1].updated.type, "unknown");
    assert.equal(changes[0].updated.value, "Edited text");
    assert.equal(changes[1].updated.value, "Edited unknown content");
});