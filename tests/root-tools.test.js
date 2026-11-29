const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const agent = require("../agent");
const processor = require("../agent/modules/text/processor");
const { START_MARKER, END_MARKER } = require("../agent/protocol");
const { toolNames } = require("../agent/tools/registry");
const { diagnoseAgent } = require("../agent/diagnostics");
const { success, failure } = require("../agent/tools/tool-result");

const {
    createAllowedRootsConfig, createRootAuthorization
} = require("../allowed-roots");

function wrap(lines, eol = "\n") {
    return [START_MARKER, ...lines, END_MARKER].join(eol);
}

function fixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-root-tools-"));

    t.after(() => fs.rmSync(directory, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    const first = path.join(directory, "first project");
    const child = path.join(first, "src");
    const second = path.join(directory, "second project");
    const unauthorized = path.join(directory, "unauthorized");

    for (const folder of [child, second, unauthorized]) {
        fs.mkdirSync(folder, { recursive: true });
    }

    fs.writeFileSync(path.join(first, "identity.txt"), "FIRST_ROOT_CONTENT");
    fs.writeFileSync(path.join(second, "identity.txt"), "SECOND_ROOT_CONTENT");

    const config = createAllowedRootsConfig(path.join(directory, "allowed-roots.json"));
    const authorization = createRootAuthorization({ config });

    return {
        directory, first: fs.realpathSync.native(first),
        second: fs.realpathSync.native(second),
        child: fs.realpathSync.native(child),
        unauthorized: fs.realpathSync.native(unauthorized),
        config, authorization
    };
}

function rootCommand(name, directory) {
    return `~~:${name} "${directory}"`;
}

function execute(lines, cwd, rootAuthorization, runner = agent) {
    const frames = [];

    return new Promise(resolve => {
        const result = runner.run({
            input: wrap(lines), cwd, rootAuthorization,
            onOutput(text, metadata) {
                frames.push({ text, ...metadata });
            },
            onExit(exit) {
                resolve({
                    exit, frames,
                    events: frames.filter(frame => frame.event),
                    raw: frames.filter(frame => !frame.event && frame.stream !== "diagnostic")
                        .map(frame => frame.text).join(""),
                    processed: frames.filter(frame => !frame.event && frame.stream !== "diagnostic")
                        .map(frame => frame.processedText ?? frame.text).join("")
                });
            }
        });

        assert.equal(result.ok, true, result.error);
    });
}

function statuses(result) {
    return result.events.filter(event => event.event === "tool-end").map(event => event.status);
}

function transitions(result) {
    return result.events.filter(event => event.event === "root-changed");
}

test("All three root tools are registered and parsed as executable tools", () => {
    const names = ["verify-root", "switch-root", "allowed-roots"];

    for (const name of names) {
        assert.ok(toolNames.includes(name));
    }

    const directory = "C:\\DevProjects\\Project with spaces";

    const parsed = agent.parse(wrap([
        rootCommand("verify-root", directory),
        rootCommand("switch-root", directory),
        "~~:allowed-roots"
    ]));

    assert.equal(parsed.ok, true, parsed.error);

    const tools = parsed.modules.filter(module => names.includes(module.type));

    assert.deepEqual(tools.map(module => module.type), names);
    assert.deepEqual(tools.map(module => module.args), [
        { path: directory }, { path: directory }, {}
    ]);
});

test("Root path parsing preserves literal Windows separators and UNC prefixes", () => {
    const paths = [
        "C:\\DevProjects\\project\\",
        "C:/DevProjects/project/",
        "\\\\server\\share\\directory",
        "C:\\DevProjects\\O'Brien"
    ];

    for (const eol of ["\n", "\r\n", "\r"]) {
        for (const directory of paths) {
            const source = wrap([rootCommand("switch-root", directory)], eol);

            const parsed = agent.parse(source);

            assert.equal(parsed.ok, true, parsed.error);

            const module = parsed.modules.find(module => module.type === "switch-root");

            assert.equal(module.args.path, directory);
            assert.equal(source.slice(module.sourceStart, module.sourceEnd),
                rootCommand("switch-root", directory));
        }
    }
});

test("Root guard arguments reject missing, empty, unquoted or multiple paths", () => {
    for (const name of ["verify-root", "switch-root"]) {
        for (const args of [
            "", '""', '"   "', "C:/Project",
            'path="C:/Project"', '"C:/Project" "D:/Other"',
            '"C:/Project', '"C:/Project" unexpected=true'
        ]) {
            const source = wrap([
                "~~:echo must-not-execute",
                `~~:${name} ${args}`
            ]);

            const parsed = agent.parse(source);

            assert.equal(parsed.ok, false, source);
            assert.equal(parsed.code, "AGENT_ROOT_ARGUMENT");

            const diagnosed = diagnoseAgent(source);

            assert.equal(diagnosed.ok, true);
            assert.equal(diagnosed.diagnostics[0].severity, "error");
            assert.equal(diagnosed.diagnostics[0].code, "AGENT_ROOT_ARGUMENT");
        }
    }
});

test("Allowed-roots cannot be given authorization or mutation arguments", () => {
    for (const args of [
        "grant=true", 'path="C:/Project"', '"C:/Project"', "revoke"
    ]) {
        const result = agent.parse(wrap([`~~:allowed-roots ${args}`]));

        assert.equal(result.ok, false);
        assert.equal(result.code, "AGENT_ROOT_ARGUMENT");
    }
});

test("Verify-root succeeds without granting authorization", async t => {
    const f = fixture(t);

    const result = await execute([
        rootCommand("verify-root", f.first + path.sep),
        "~~:echo VERIFICATION_COMPLETE"
    ], f.first, f.authorization);

    assert.equal(result.exit.code, 0, result.raw);
    assert.deepEqual(statuses(result), ["done", "done"]);
    assert.match(result.raw, /Root verified:/);
    assert.match(result.raw, /VERIFICATION_COMPLETE/);
    assert.deepEqual(transitions(result), []);
    assert.deepEqual(f.authorization.list(), { permanent: [], temporary: [] });
});

for (const policy of ["stop", "skip-section", "continue-next-tool"]) {
    test(`Root verification failure overrides error=${policy}`, async t => {
        const f = fixture(t);

        const result = await execute([
            `~~:section error=${policy}`,
            rootCommand("verify-root", f.second),
            '~~:write path="unexpected.txt"',
            "```",
            "must not execute",
            "```",
            "~~:section error=continue-next-tool",
            "~~:echo MUST_NOT_EXECUTE"
        ], f.first, f.authorization);

        assert.equal(result.exit.code, 1, result.raw);
        assert.deepEqual(statuses(result), ["failed", "skipped", "skipped"]);

        assert.ok(result.raw.includes(f.first));
        assert.ok(result.raw.includes(f.second));

        assert.match(result.raw, /Root verification failed/);
        assert.match(result.raw, /root guard failed/);
        assert.doesNotMatch(result.raw, /MUST_NOT_EXECUTE/);
        assert.equal(fs.existsSync(path.join(f.first, "unexpected.txt")), false);
        assert.deepEqual(transitions(result), []);
    });

    test(`Unauthorized root switch overrides error=${policy}`, async t => {
        const f = fixture(t);

        f.authorization.grantTemporary(f.first);

        const result = await execute([
            `~~:section error=${policy}`,
            rootCommand("switch-root", f.unauthorized),
            "~~:echo MUST_NOT_EXECUTE",
            "~~:section",
            "~~:echo ALSO_MUST_NOT_EXECUTE"
        ], f.first, f.authorization);

        assert.equal(result.exit.code, 1, result.raw);
        assert.deepEqual(statuses(result), ["failed", "skipped", "skipped"]);
        assert.match(result.raw, /Root switch denied/);
        assert.doesNotMatch(result.raw, /MUST_NOT_EXECUTE/);
        assert.deepEqual(transitions(result), []);
        assert.deepEqual(f.authorization.list().temporary, [f.first]);
    });
}

test("Root switching fails closed without an authorization service", async t => {
    const f = fixture(t);

    const result = await execute([
        "~~:section error=continue-next-tool",
        rootCommand("switch-root", f.second),
        "~~:echo MUST_NOT_EXECUTE"
    ], f.first);

    assert.equal(result.exit.code, 1);
    assert.deepEqual(statuses(result), ["failed", "skipped"]);
    assert.match(result.raw, /authorization is unavailable/);
    assert.deepEqual(transitions(result), []);
});

test("Relative root destinations fail at execution and abort subsequent operations", async t => {
    const f = fixture(t);

    f.authorization.grantTemporary(f.first);

    const result = await execute([
        "~~:section error=continue-next-tool",
        rootCommand("switch-root", "."),
        "~~:echo MUST_NOT_EXECUTE"
    ], f.first, f.authorization);

    assert.equal(result.exit.code, 1);
    assert.deepEqual(statuses(result), ["failed", "skipped"]);
    assert.match(result.raw, /absolute directory path is required/);
    assert.deepEqual(transitions(result), []);
});

test("Authorized root switching changes subsequent file operations", async t => {
    const f = fixture(t);

    f.authorization.grantTemporary(f.first);
    f.config.add(f.second);

    const result = await execute([
        '~~:read path="identity.txt"',
        rootCommand("switch-root", f.second),
        rootCommand("verify-root", f.second),
        '~~:read path="identity.txt"',
        '~~:write path="created.txt"',
        "```",
        "SECOND_ONLY",
        "```",
        "~~:section title=Return",
        rootCommand("switch-root", f.first),
        rootCommand("verify-root", f.first),
        '~~:read path="identity.txt"'
    ], f.first, f.authorization);

    assert.equal(result.exit.code, 0, result.raw);
    assert.ok(statuses(result).every(status => status === "done"));

    assert.deepEqual(transitions(result).map(event => ({
        previousRoot: event.previousRoot, root: event.root
    })), [
        { previousRoot: f.first, root: f.second },
        { previousRoot: f.second, root: f.first }
    ]);

    assert.match(result.raw, /FIRST_ROOT_CONTENT/);
    assert.match(result.raw, /SECOND_ROOT_CONTENT/);

    assert.equal(fs.existsSync(path.join(f.first, "created.txt")), false);
    assert.equal(fs.readFileSync(path.join(f.second, "created.txt"), "utf8").trim(), "SECOND_ONLY");
});

test("Switching to a descendant and back uses the same authorization", async t => {
    const f = fixture(t);

    f.authorization.grantTemporary(f.first);

    const result = await execute([
        rootCommand("switch-root", f.child),
        rootCommand("verify-root", f.child),
        rootCommand("switch-root", f.first),
        rootCommand("verify-root", f.first)
    ], f.first, f.authorization);

    assert.equal(result.exit.code, 0, result.raw);
    assert.deepEqual(statuses(result), ["done", "done", "done", "done"]);
    assert.deepEqual(transitions(result).map(event => event.root), [f.child, f.first]);
    assert.deepEqual(f.authorization.list().temporary, [f.first]);
});

test("Failed switching preserves the last successfully selected root", async t => {
    const f = fixture(t);

    f.authorization.grantTemporary(f.second);

    const result = await execute([
        rootCommand("switch-root", f.second),
        rootCommand("switch-root", f.unauthorized),
        "~~:echo MUST_NOT_EXECUTE"
    ], f.first, f.authorization);

    assert.equal(result.exit.code, 1, result.raw);
    assert.deepEqual(statuses(result), ["done", "failed", "skipped"]);
    assert.deepEqual(transitions(result).map(event => event.root), [f.second]);

    assert.ok(result.raw.includes(`Current root: ${f.second}`));
});

test("Allowed-roots reports current, permanent and temporary roots without modifying them", async t => {
    const f = fixture(t);

    f.authorization.grantTemporary(f.first);
    f.config.add(f.second);

    const before = f.authorization.list();

    const result = await execute([
        "~~:allowed-roots",
        rootCommand("switch-root", f.second),
        "~~:allowed-roots"
    ], f.first, f.authorization);

    assert.equal(result.exit.code, 0, result.raw);
    assert.deepEqual(statuses(result), ["done", "done", "done"]);
    assert.ok(result.raw.includes(`Current root: ${f.first}`));
    assert.ok(result.raw.includes(`Current root: ${f.second}`));
    assert.match(result.raw, /Permanent allowed roots:/);
    assert.match(result.raw, /Temporary allowed roots/);
    assert.match(result.raw, /Canonical descendants/);
    assert.deepEqual(f.authorization.list(), before);
});

test("Missing allowed-roots configuration is an ordinary tool failure", async t => {
    const f = fixture(t);

    const result = await execute([
        "~~:section error=continue-next-tool",
        "~~:allowed-roots",
        "~~:echo RECOVERED"
    ], f.first);

    assert.equal(result.exit.code, 1);
    assert.deepEqual(statuses(result), ["failed", "done"]);
    assert.match(result.raw, /RECOVERED/);
});

test("Root transitions retain section and tool identities", async t => {
    const f = fixture(t);

    f.authorization.grantTemporary(f.second);

    const result = await execute([
        "~~:section title=Switch",
        rootCommand("switch-root", f.second),
        "~~:echo AFTER_SWITCH"
    ], f.first, f.authorization);

    assert.equal(result.exit.code, 0);

    const [change] = transitions(result);
    const start = result.events.find(event => event.event === "tool-start");
    const end = result.events.find(event => event.event === "tool-end");

    assert.equal(change.sectionId, start.sectionId);
    assert.equal(change.toolId, start.toolId);
    assert.equal(change.toolId, end.toolId);

    assert.ok(result.events.indexOf(change) > result.events.indexOf(start));
    assert.ok(result.events.indexOf(change) < result.events.indexOf(end));
});

test("Permanent revocation during a batch prevents a later switch", async t => {
    const f = fixture(t);

    f.config.add(f.second);

    const frames = [];
    let switchCount = 0;

    const result = await new Promise(resolve => {
        const started = agent.run({
            input: wrap([
                rootCommand("switch-root", f.second),
                "~~:section error=continue-next-tool",
                rootCommand("switch-root", f.second),
                "~~:echo MUST_NOT_EXECUTE"
            ]),
            cwd: f.first, rootAuthorization: f.authorization,
            onOutput(text, metadata) {
                frames.push({ text, ...metadata });

                if (metadata?.event === "root-changed") {
                    switchCount++;
                    f.config.remove(f.second);
                }
            },
            onExit: resolve
        });

        assert.equal(started.ok, true, started.error);
    });

    assert.equal(result.code, 1);
    assert.equal(switchCount, 1);

    assert.deepEqual(
        frames.filter(frame => frame.event === "tool-end").map(frame => frame.status),
        ["done", "failed", "skipped"]
    );
});

test("Root guard timeouts cannot resume a later section", async t => {
    const f = fixture(t);
    const events = [];

    const exit = await new Promise(resolve => {
        const started = processor.run({
            input: [
                { type: "section", args: { timeout: "25", error: "skip-section" } },
                { type: "switch-root", args: { path: f.second } },
                { type: "section", args: {} },
                { type: "echo", value: "MUST_NOT_EXECUTE" }
            ],
            cwd: f.first,
            tools: {
                "switch-root": {
                    run(_args, context) {
                        return new Promise(settle => {
                            if (context.signal.aborted) {
                                settle(failure("Cancelled"));
                                return;
                            }

                            context.signal.addEventListener("abort",
                                () => settle(failure("Cancelled")), { once: true });
                        });
                    }
                },
                echo: { run() { return success("unexpected"); } }
            },
            onOutput(_text, metadata) {
                if (metadata?.event) events.push(metadata);
            },
            onExit: resolve
        });

        assert.equal(started.ok, true, started.error);
    });

    assert.equal(exit.signal, "timeout");

    assert.deepEqual(
        events.filter(event => event.event === "tool-end").map(event => event.status),
        ["interrupted", "skipped"]
    );

    assert.equal(events.some(event => event.event === "root-changed"), false);
});

test("Ordinary tools cannot publish a root transition through their results", async t => {
    const f = fixture(t);
    const observed = [];
    const events = [];

    const exit = await new Promise(resolve => {
        const started = processor.run({
            input: [
                { type: "echo", value: "first" },
                { type: "echo", value: "second" }
            ],
            cwd: f.first,
            rootAuthorization: f.authorization,
            tools: {
                echo: {
                    run(_args, context) {
                        observed.push(context.cwd);

                        assert.equal(context.resolveRootSwitch, undefined);
                        assert.equal(context.listAllowedRoots, undefined);

                        return { ...success(), nextRoot: f.unauthorized };
                    }
                }
            },
            onOutput(_text, metadata) {
                if (metadata?.event) events.push(metadata);
            },
            onExit: resolve
        });

        assert.equal(started.ok, true, started.error);
    });

    assert.equal(exit.code, 0);
    assert.deepEqual(observed, [f.first, f.first]);
    assert.equal(events.some(event => event.event === "root-changed"), false);
});

test("Windows Git, Exec and PowerShell use the switched execution root", {
    skip: process.platform !== "win32", timeout: 30000
}, async t => {
    const f = fixture(t);

    f.config.add(f.second);

    const result = await execute([
        rootCommand("switch-root", f.second),
        "~~:git init -q",
        "~~:exec Set-Content -LiteralPath 'exec-root.txt' -Value (Get-Location).Path",
        "~~:pwsh",
        "```powershell",
        "Set-Content -LiteralPath 'pwsh-root.txt' -Value (Get-Location).Path",
        "```"
    ], f.first, f.authorization);

    assert.equal(result.exit.code, 0, result.raw);

    assert.equal(fs.existsSync(path.join(f.first, ".git")), false);
    assert.equal(fs.existsSync(path.join(f.second, ".git")), true);

    for (const file of ["exec-root.txt", "pwsh-root.txt"]) {
        assert.equal(fs.existsSync(path.join(f.first, file)), false);
        assert.equal(fs.readFileSync(path.join(f.second, file), "utf8").trim(), f.second);
    }
});