const test = require("node:test");
const assert = require("node:assert/strict");

const { diagnoseAgent, MAX_DIAGNOSTICS } = require("../agent/diagnostics");
const { parse } = require("../agent/parser");
const { toolNames } = require("../agent/tools/registry");
const { detect, create } = require("../ui/wrong-mode");

const tools = new Set(toolNames);
const fence = String.fromCharCode(96).repeat(3);
const script = type => [`~~:${type}`, fence, "echo hello", fence].join("\n");
const batch = body => ["@agent-start", body, "@agent-end"].join("\n");

test("Unavailable script tools are advisory on both platforms", () => {
    const source = batch([script("pwsh"), script("bash"), "~~:exec echo hello"].join("\n"));

    for (const [platform, unavailable, available] of [
        ["win32", "bash", "pwsh"],
        ["linux", "pwsh", "bash"]
    ]) {
        const result = diagnoseAgent(source, { platform });

        assert.equal(result.ok, true);
        assert.equal(result.diagnostics.length, 1);
        assert.equal(result.omitted, 0);

        const warning = result.diagnostics[0];

        assert.equal(warning.severity, "warning");
        assert.equal(warning.code, "AGENT_PLATFORM_UNAVAILABLE");
        assert.equal(source.slice(warning.start, warning.end), `~~:${unavailable}`);
        assert.ok(warning.message.includes(available));
        assert.ok(warning.message.includes("section error policy"));

        assert.equal(parse(source, tools).ok, true);
    }
});

test("Platform warnings preserve physical source positions", () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
        const source = ["Outside 😀", "@agent-start", "  ~~:PWSH", fence, "echo hello", fence, "@agent-end"].join(eol);
        const result = diagnoseAgent(source, { platform: "linux" });

        assert.equal(result.ok, true);
        assert.equal(result.diagnostics.length, 1);
        assert.equal(result.diagnostics[0].start, source.indexOf("~~:PWSH"));
        assert.equal(source.slice(result.diagnostics[0].start, result.diagnostics[0].end), "~~:PWSH");
    }
});

test("Unavailable-tool names in literal payloads and external text are not warned", () => {
    const source = [
        "~~:pwsh",
        "@agent-start",
        "~~:write path=example.txt",
        fence,
        "~~:pwsh",
        fence,
        "~~:echo ~~:pwsh",
        "@agent-end",
        "~~:pwsh"
    ].join("\n");

    assert.deepEqual(diagnoseAgent(source, { platform: "linux" }), {
        ok: true, diagnostics: [], omitted: 0
    });
});

test("Unknown content and platform warnings share the diagnostic budget", () => {
    const source = batch(["Unknown content", ...Array.from({ length: MAX_DIAGNOSTICS + 5 }, () => script("pwsh"))].join("\n"));
    const result = diagnoseAgent(source, { platform: "linux" });

    assert.equal(result.ok, true);
    assert.equal(result.diagnostics.length, MAX_DIAGNOSTICS);
    assert.equal(result.omitted, 6);
    assert.equal(result.diagnostics[0].code, "AGENT_UNKNOWN_CONTENT");
    assert.ok(result.diagnostics.slice(1).every(item => item.code === "AGENT_PLATFORM_UNAVAILABLE"));
});

const example = batch("~~:echo example");
const bashDetect = source => detect(source, "bash");

test("Bash wrong-mode detection recognizes actual Agent batches", () => {
    for (const eol of ["\n", "\r\n", "\r"]) {
        assert.ok(bashDetect(example.replace(/\n/g, eol)));
    }

    assert.ok(bashDetect("printf '%s\\n' hello\n" + example));
    assert.equal(bashDetect("pwd\nprintf '%s\\n' hello"), null);
});

test("Bash multiline literals do not trigger wrong-mode warnings", () => {
    for (const source of [
        "value='\n" + example + "\n'",
        'value="\n' + example + '\n"',
        "value=$'escaped\\' quote\n" + example + "\n'",
        'value="escaped\\" quote\n' + example + '\n"',
        "value=`\n" + example + "\n`"
    ]) {
        assert.equal(bashDetect(source), null, source);
        assert.ok(bashDetect(source + "\n" + example));
    }
});

test("Common Bash heredoc bodies are not interpreted as Agent input", () => {
    for (const [opening, closing] of [
        ["cat <<EOF", "EOF"],
        ["cat <<'EOF'", "EOF"],
        ['cat <<"EOF"', "EOF"],
        ["cat <<\\EOF", "EOF"],
        ["cat <<-EOF", "\tEOF"],
        ["cat << 'EXAMPLE TEXT'", "EXAMPLE TEXT"]
    ]) {
        const source = [opening, "", example, closing].join("\n");

        assert.equal(bashDetect(source), null, source);
        assert.ok(bashDetect(source + "\n" + example));
    }
});

test("Bash wrong-mode detection handles successive heredoc bodies", () => {
    const source = [
        "cat <<FIRST <<'SECOND'",
        example,
        "FIRST",
        example,
        "SECOND"
    ].join("\n");

    assert.equal(bashDetect(source), null);
    assert.ok(bashDetect(source + "\n" + example));
});

test("Bash comments and here-strings do not incorrectly open heredocs", () => {
    for (const prefix of [
        "# cat <<EOF",
        "printf '%s' '<<EOF'",
        'cat <<< "$HOME"',
        'printf "%s" "a <<EOF"'
    ]) {
        assert.ok(bashDetect(prefix + "\n" + example), prefix);
    }

    assert.equal(bashDetect(example.split("\n").map(line => "# " + line).join("\n")), null);
});

test("Bash wrong-mode controller preserves advisory mode and snapshot behavior", () => {
    let snapshot = { mode: "shell", source: "cat <<'EOF'\n" + example + "\nEOF" };
    let pending;
    let result;

    const controller = create({
        language: "bash",
        getSnapshot: () => snapshot,
        render: value => { result = value; },
        schedule(callback) { pending = callback; return 1; },
        cancel() { pending = null; }
    });

    try {
        controller.refresh();
        pending();
        assert.equal(result, null);

        snapshot = { mode: "shell", source: example };
        controller.refresh();
        assert.equal(result, null);
        pending();
        assert.ok(result);

        snapshot = { mode: "agent", source: example };
        controller.refresh();
        assert.equal(result, null);
    } finally {
        controller.dispose();
    }
});