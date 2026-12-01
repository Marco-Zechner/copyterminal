const test = require("node:test");
const assert = require("node:assert/strict");

const {
    classifyPrompt,
    createPromptDetector,
    PROMPT_QUIET_MS,
    MAX_PROMPT_TAIL_CHARS
} = require("../shell/prompt-detector");

function fixture() {
    const reasons = [];
    const timers = new Map();

    let nextId = 0;
    let now = 0;

    const detector = createPromptDetector({
        onPrompt: reason => reasons.push(reason),
        setTimer(callback, delay) {
            const id = ++nextId;

            timers.set(id, { callback, due: now + delay });

            return id;
        },
        clearTimer: id => timers.delete(id)
    });

    function advance(ms) {
        const target = now + ms;

        while (true) {
            const next = [...timers.entries()]
                .filter(([, timer]) => timer.due <= target)
                .sort((a, b) => a[1].due - b[1].due)[0];

            if (!next) break;

            const [id, timer] = next;

            timers.delete(id);
            now = timer.due;
            timer.callback();
        }

        now = target;
    }

    return { detector, reasons, timers, advance };
}

test("Recognizes Python-style interactive input labels", () => {
    for (const prompt of [
        "First number: ",
        "Second number: ",
        "Operator (+, -, *, /): ",
        "Select option: ",
        "Enter Unicode text: ",
        "Enter text via stderr: ",
        "Press Enter without typing: ",
        "Choose a destination> "
    ]) {
        assert.equal(classifyPrompt(prompt), "input-label", prompt);
    }
});

test("Recognizes real package manager confirmation formats", () => {
    for (const prompt of [
        "Proceed (Y/n)? ",
        "Really exit? [y/N]: ",
        "Continue? [yes/no]",
        "Install package? [N/y]",
        "Proceed (n/Y): "
    ]) {
        assert.equal(classifyPrompt(prompt), "confirmation", prompt);
    }
});

test("Recognizes common questions", () => {
    for (const prompt of [
        "What is your name? ",
        "Would you like to continue?",
        "Continue?",
        "Retry?"
    ]) {
        assert.equal(classifyPrompt(prompt), "question", prompt);
    }
});

test("Recognizes common sensitive input labels", () => {
    for (const prompt of [
        "Password: ",
        "Enter your password: ",
        "Passphrase for key: ",
        "PIN: "
    ]) {
        assert.equal(classifyPrompt(prompt), "sensitive-input", prompt);
    }
});

test("Ordinary output is not treated as an input prompt", () => {
    for (const text of [
        "",
        "Building project...",
        "Installing collected packages: colorama",
        "Successfully installed colorama-0.4.6",
        "Result: 42",
        "WARNING: Skipping package",
        "Error: Enter a valid number.",
        "Enter directory: C:/existing",
        "First number: 19",
        "Select option: completed",
        "Test results:",
        "Progress: 100%",
        "Write-Output 'Continue?'"
    ]) {
        assert.equal(classifyPrompt(text), null, text);
    }
});

test("Recognizes only the latest output line", () => {
    assert.equal(classifyPrompt("Starting...\r\nFirst number: "), "input-label");
    assert.equal(classifyPrompt("First number: \r\nWorking..."), null);
    assert.equal(classifyPrompt("First number:\r\n"), "input-label");
    assert.equal(classifyPrompt("Progress: 40%\rProgress: 80%"), null);
});

test("Ignores ANSI styling for recognition", () => {
    assert.equal(classifyPrompt("\x1b[33mProceed (Y/n)?\x1b[0m "), "confirmation");
});

test("Split prompts are recognized after the quiet interval", () => {
    const f = fixture();

    f.detector.observe("First ");
    f.advance(PROMPT_QUIET_MS);

    assert.deepEqual(f.reasons, []);

    f.detector.observe("num");
    f.detector.observe("ber: ");

    f.advance(PROMPT_QUIET_MS - 1);

    assert.deepEqual(f.reasons, []);

    f.advance(1);

    assert.deepEqual(f.reasons, ["input-label"]);
});

test("Additional output cancels a premature prompt candidate", () => {
    const f = fixture();

    f.detector.observe("Enter number: ");
    f.advance(PROMPT_QUIET_MS / 2);
    f.detector.observe("42\r\nCompleted.");

    f.advance(PROMPT_QUIET_MS * 2);

    assert.deepEqual(f.reasons, []);
    assert.equal(f.timers.size, 0);
});

test("Inactivity alone does not produce an interaction notification", () => {
    const f = fixture();

    f.detector.observe("Compiling project...");
    f.advance(60 * 60 * 1000);

    assert.deepEqual(f.reasons, []);
    assert.equal(f.timers.size, 0);
});

test("New output restarts the quiet interval", () => {
    const f = fixture();

    f.detector.observe("Proceed (Y/n)?");
    f.advance(PROMPT_QUIET_MS / 2);
    f.detector.observe(" ");

    f.advance(PROMPT_QUIET_MS / 2);

    assert.deepEqual(f.reasons, []);

    f.advance(PROMPT_QUIET_MS / 2);

    assert.deepEqual(f.reasons, ["confirmation"]);
});

test("Input submission resets an unconfirmed candidate", () => {
    const f = fixture();

    f.detector.observe("First number: ");
    f.detector.reset();

    f.advance(PROMPT_QUIET_MS * 2);

    assert.deepEqual(f.reasons, []);

    f.detector.observe("Second number: ");
    f.advance(PROMPT_QUIET_MS);

    assert.deepEqual(f.reasons, ["input-label"]);
});

test("Each process produces at most one automatic prompt notification", () => {
    const f = fixture();

    f.detector.observe("First number: ");
    f.advance(PROMPT_QUIET_MS);

    f.detector.reset();
    f.detector.observe("Second number: ");
    f.advance(PROMPT_QUIET_MS);

    assert.deepEqual(f.reasons, ["input-label"]);
});

test("Disposal cancels pending detection and rejects subsequent output", () => {
    const f = fixture();

    f.detector.observe("Proceed (Y/n)? ");
    f.detector.dispose();
    f.detector.dispose();

    f.advance(PROMPT_QUIET_MS * 2);

    f.detector.observe("Password: ");
    f.advance(PROMPT_QUIET_MS * 2);

    assert.deepEqual(f.reasons, []);
    assert.equal(f.timers.size, 0);
});

test("Recognition remains bounded after large process output", () => {
    const f = fixture();

    f.detector.observe("x".repeat(MAX_PROMPT_TAIL_CHARS * 100) + "\nEnter value: ");

    f.advance(PROMPT_QUIET_MS);

    assert.deepEqual(f.reasons, ["input-label"]);
});

test("An ANSI sequence split across chunks does not hide a prompt", () => {
    const f = fixture();

    f.detector.observe("\x1b[3");
    f.detector.observe("3mProceed (Y/");
    f.detector.observe("n)?\x1b[");
    f.detector.observe("0m ");

    f.advance(PROMPT_QUIET_MS);

    assert.deepEqual(f.reasons, ["confirmation"]);
});