const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { defaults, normalize, validatePatch, snapToAnchor } = require("../ui/menu-settings");
const { SETTINGS_FILE, createSettingsConfig } = require("../settings-config");

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-settings-"));
    const file = path.join(directory, "menu-settings.json");

    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

    return { directory, file, service: createSettingsConfig(file) };
}

test("the default settings file belongs to the CopyTerminal project", () => {
    assert.equal(SETTINGS_FILE, path.resolve(__dirname, "../menu-settings.json"));
});

test("missing settings return independent default snapshots", t => {
    const { service, file } = fixture(t);
    const first = service.load();

    assert.deepEqual(first, defaults);

    first.focusDimming = 80;

    assert.deepEqual(service.load(), defaults);
    assert.equal(fs.existsSync(file), false);
});

test("all nine preferences survive recreation of the configuration service", t => {
    const { file, service } = fixture(t);

    const settings = {
        shareInputFragments: true,
        shareOutputFragments: true,
        focusDimming: 65,
        focusGrayscale: 90,
        replaceSameSyntax: 160,
        replaceDiffSyntax: "diff",
        replaceDiffHighlight: "underline",
        replaceDiffWhitespace: "hidden",
        replaceDiffContrast: 83
    };

    assert.deepEqual(service.save(settings), settings);
    assert.deepEqual(createSettingsConfig(file).load(), settings);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), settings);
});

test("a missing whitespace preference receives its default without rewriting the file", t => {
    const { file, service } = fixture(t);
    const { replaceDiffWhitespace, ...settings } = defaults;
    const original = JSON.stringify({ ...settings, focusDimming: 60 });

    fs.writeFileSync(file, original);

    assert.deepEqual(service.load(), { ...defaults, focusDimming: 60 });
    assert.equal(service.load().replaceDiffWhitespace, "dotted");
    assert.equal(fs.readFileSync(file, "utf8"), original);

    for (const value of ["full", "dotted", "hidden"]) {
        assert.equal(service.save({ replaceDiffWhitespace: value }).replaceDiffWhitespace, value);
        assert.equal(service.load().focusDimming, 60);
    }
});

test("saving a partial update preserves unrelated preferences", t => {
    const { file, service } = fixture(t);

    service.save({ focusDimming: 40, shareInputFragments: true });
    createSettingsConfig(file).save({ replaceDiffSyntax: "diff" });

    assert.deepEqual(service.load(), {
        ...defaults,
        focusDimming: 40,
        shareInputFragments: true,
        replaceDiffSyntax: "diff"
    });
});

test("settings validation rejects unknown keys and invalid value types", () => {
    for (const patch of [
        null, [], "settings", { unknown: true },
        { focusDimming: -1 }, { focusDimming: 81 },
        { focusDimming: 2.5 }, { focusGrayscale: "50" },
        { focusGrayscale: 101 }, { shareInputFragments: "true" },
        { replaceSameSyntax: -1 }, { replaceSameSyntax: 201 },
        { replaceSameSyntax: "100" }, { replaceSameSyntax: 0.5 },
        { replaceDiffContrast: -1 }, { replaceDiffContrast: 101 },
        { replaceDiffContrast: 0.5 }, { replaceDiffHighlight: true },
        { replaceDiffHighlight: "red" }, { replaceDiffSyntax: "invalid" },
        { replaceDiffWhitespace: "invalid" }, { replaceDiffWhitespace: true },
        { replaceSyntax: "white" }, { replaceBackground: "diff" }, { replaceFont: "white" },
        JSON.parse('{"__proto__":{"polluted":true}}')
    ]) {
        assert.throws(() => validatePatch(patch));
    }

    assert.deepEqual(normalize({ focusDimming: 0, focusGrayscale: 100 }), {
        ...defaults, focusDimming: 0, focusGrayscale: 100
    });
});

test("continuous appearance sliders accept every integer position", () => {
    for (let value = 0; value <= 200; value++) {
        assert.deepEqual(validatePatch({ replaceSameSyntax: value }), { replaceSameSyntax: value });
    }

    for (let value = 0; value <= 100; value++) {
        assert.deepEqual(validatePatch({ replaceDiffContrast: value }), { replaceDiffContrast: value });
    }
});

test("Ctrl-snapping chooses the nearest of three anchors", () => {
    for (const [maximum, expected] of [
        [200, [[0, 0], [49, 0], [50, 100], [100, 100], [149, 100], [150, 200], [200, 200]]],
        [100, [[0, 0], [24, 0], [25, 50], [50, 50], [74, 50], [75, 100], [100, 100]]]
    ]) {
        for (const [value, anchor] of expected) {
            assert.equal(snapToAnchor(value, maximum), anchor);
        }
    }
});

test("invalid updates leave existing settings bytes unchanged", t => {
    const { file, service } = fixture(t);

    service.save({ replaceDiffSyntax: "diff" });
    const before = fs.readFileSync(file);

    assert.throws(() => service.save({ replaceDiffSyntax: "invalid" }));
    assert.deepEqual(fs.readFileSync(file), before);
});

test("malformed configuration is reported and never overwritten", t => {
    const { file, service } = fixture(t);

    for (const text of ["not json", "null", "[]", '{"focusDimming":999}']) {
        fs.writeFileSync(file, text);

        assert.throws(() => service.load(), /Invalid menu-settings.json/);
        assert.throws(() => service.save({ focusGrayscale: 50 }));
        assert.equal(fs.readFileSync(file, "utf8"), text);
    }
});

test("settings replacement leaves no temporary files", t => {
    const { directory, service } = fixture(t);

    service.save({ replaceSameSyntax: 0 });
    service.save({ replaceSameSyntax: 100 });

    assert.deepEqual(fs.readdirSync(directory), ["menu-settings.json"]);
});

test("directories are rejected as configuration files", t => {
    const { file, service } = fixture(t);

    fs.mkdirSync(file);

    assert.throws(() => service.load(), /regular file/);
    assert.throws(() => service.save({ focusDimming: 30 }), /regular file/);
});