const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const { acquireConfigLock } = require("../config-lock");

const {
    createReminderPolicy, installationKey, isEligible,
    MAX_POLICY_BYTES, MAX_CLAIMS
} = require("../extensions/reminder-policy");

const ID = "prefer-guarded-file-tools";

function fixture(t) {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "copyterminal-reminder-policy-"));
    const root = fs.realpathSync.native(temporary);
    const data = path.join(root, "data");
    const file = path.join(data, "reminder-policy.json");
    const reminders = path.join(root, "reminders");
    const store = createReminderPolicy(data);

    t.after(() => fs.rmSync(temporary, {
        recursive: true, force: true, maxRetries: 5, retryDelay: 100
    }));

    return {
        root, data, file, reminders, store,
        reopen: () => createReminderPolicy(data)
    };
}

function candidate(id = ID, cooldownRuns = 3) {
    return { id, cooldownRuns };
}

test("Reminder policy has immutable defaults and read-only loading does not create storage", t => {
    const f = fixture(t);

    const policy = f.store.load();

    assert.deepEqual(policy, {
        version: 1, enabled: true, disabledIds: [],
        revision: null, run: 0, deliveries: []
    });

    assert.ok(Object.isFrozen(policy));
    assert.ok(Object.isFrozen(policy.disabledIds));
    assert.ok(Object.isFrozen(policy.deliveries));
    assert.equal(fs.existsSync(f.data), false);

    assert.equal(isEligible(policy, f.reminders, ID, 3), true);
    assert.deepEqual(f.store.setGlobalEnabled(true), policy);
    assert.equal(fs.existsSync(f.file), false);
});

test("Global and individual enable settings persist without resetting unrelated policy", t => {
    const f = fixture(t);

    const first = f.store.setReminderEnabled(ID, false);

    assert.equal(first.enabled, true);
    assert.deepEqual(first.disabledIds, [ID]);
    assert.match(first.revision, /^[0-9a-f-]{36}$/);

    const disabled = f.reopen().setGlobalEnabled(false);

    assert.equal(disabled.enabled, false);
    assert.deepEqual(disabled.disabledIds, [ID]);
    assert.notEqual(disabled.revision, first.revision);

    const unchanged = f.store.setGlobalEnabled(false);

    assert.deepEqual(unchanged, disabled);

    const enabled = f.reopen().setGlobalEnabled(true);

    assert.equal(isEligible(enabled, f.reminders, ID, 0), false);
    assert.equal(isEligible(enabled, f.reminders, "other-reminder", 0), true);

    const restored = f.store.setReminderEnabled(ID, true);

    assert.deepEqual(restored.disabledIds, []);
    assert.deepEqual(f.reopen().load(), restored);
    assert.equal(isEligible(restored, f.reminders, ID, 0), true);
    assert.equal(restored.run, 0);
});

test("A three-run cooldown requires three intervening completed runs and survives reopening the store", t => {
    const f = fixture(t);

    const first = f.store.beginRun();

    assert.equal(first.run, 1);
    assert.equal(isEligible(first, f.reminders, ID, 3), true);
    assert.deepEqual(f.store.claim(first, f.reminders, [candidate()]), [ID]);

    for (let number = 2; number <= 4; number++) {
        const store = f.reopen();
        const current = store.beginRun();

        assert.equal(current.run, number);
        assert.equal(isEligible(current, f.reminders, ID, 3), false);
        assert.deepEqual(store.claim(current, f.reminders, [candidate()]), []);
    }

    const fifth = f.reopen().beginRun();

    assert.equal(fifth.run, 5);
    assert.equal(isEligible(fifth, f.reminders, ID, 3), true);
    assert.deepEqual(f.store.claim(fifth, f.reminders, [candidate()]), [ID]);

    assert.deepEqual(f.store.load().deliveries, [{
        key: installationKey(f.reminders, ID), run: 5
    }]);
});

test("Zero cooldown permits the next run but duplicate and out-of-order claims remain suppressed", t => {
    const f = fixture(t);

    const first = f.store.beginRun();
    const second = f.reopen().beginRun();

    assert.deepEqual(f.store.claim(second, f.reminders, [candidate(ID, 0)]), [ID]);
    assert.deepEqual(f.reopen().claim(first, f.reminders, [candidate(ID, 0)]), []);
    assert.deepEqual(f.reopen().claim(second, f.reminders, [candidate(ID, 0)]), []);

    const third = f.store.beginRun();

    assert.equal(isEligible(third, f.reminders, ID, 0), true);
    assert.deepEqual(f.reopen().claim(third, f.reminders, [candidate(ID, 0)]), [ID]);
    assert.equal(f.store.load().deliveries[0].run, 3);
});

test("Cooldown identities are independent across installation roots and reminder IDs", t => {
    const f = fixture(t);

    const alternate = path.join(f.root, "alternate-reminders");
    const first = f.store.beginRun();

    assert.deepEqual(f.store.claim(first, f.reminders, [candidate()]), [ID]);

    const second = f.store.beginRun();

    assert.equal(isEligible(second, f.reminders, ID, 3), false);
    assert.equal(isEligible(second, alternate, ID, 3), true);
    assert.equal(isEligible(second, f.reminders, "other-reminder", 3), true);

    assert.deepEqual(f.store.claim(second, alternate, [candidate()]), [ID]);
    assert.deepEqual(f.store.claim(second, f.reminders, [candidate("other-reminder")]), ["other-reminder"]);
    assert.equal(f.store.load().deliveries.length, 3);

    const persisted = fs.readFileSync(f.file, "utf8");

    assert.equal(persisted.includes(f.reminders), false);
    assert.equal(persisted.includes(alternate), false);
});

test("Intervening settings changes invalidate prepared deliveries without clearing cooldown history", t => {
    const f = fixture(t);

    const first = f.store.beginRun();
    assert.deepEqual(f.store.claim(first, f.reminders, [candidate()]), [ID]);

    const observed = f.store.beginRun();

    f.reopen().setGlobalEnabled(false);
    f.reopen().setGlobalEnabled(true);

    assert.deepEqual(f.store.claim(observed, f.reminders, [candidate("other-reminder")]), []);
    assert.equal(f.store.load().deliveries.length, 1);

    const later = f.store.beginRun();

    f.reopen().setReminderEnabled(ID, false);
    f.reopen().setReminderEnabled(ID, true);

    assert.deepEqual(f.store.claim(later, f.reminders, [candidate(ID, 0)]), []);
    assert.equal(f.store.load().deliveries[0].run, 1);

    const current = f.store.beginRun();
    assert.deepEqual(f.store.claim(current, f.reminders, [candidate(ID, 0)]), [ID]);
});

test("Expired cooldown records are pruned and invalid claims cannot change persisted state", t => {
    const f = fixture(t);

    const first = f.store.beginRun();
    f.store.claim(first, f.reminders, [candidate(ID, 100)]);

    for (let i = 0; i < 100; i++) f.store.beginRun();

    const lastSuppressed = f.store.load();

    assert.equal(lastSuppressed.run, 101);
    assert.equal(isEligible(lastSuppressed, f.reminders, ID, 100), false);
    assert.equal(lastSuppressed.deliveries.length, 1);

    const expired = f.store.beginRun();

    assert.equal(expired.run, 102);
    assert.equal(expired.deliveries.length, 0);
    assert.equal(isEligible(expired, f.reminders, ID, 100), true);

    for (const invalid of [
        [candidate("../outside")],
        [candidate(ID, -1)],
        [candidate(ID, 101)],
        [candidate(), candidate()],
        Array.from({ length: MAX_CLAIMS + 1 }, (_, i) => candidate(`reminder-${i}`))
    ]) {
        assert.throws(() => f.store.claim(expired, f.reminders, invalid));
    }

    assert.throws(() => f.store.claim({ ...expired, run: 9999 }, f.reminders, [candidate()]));
    assert.throws(() => f.store.claim(expired, ".", [candidate()]));
    assert.throws(() => f.store.setGlobalEnabled("true"));
    assert.throws(() => f.store.setReminderEnabled("../outside", true));

    assert.deepEqual(f.store.load(), expired);
});

test("Corrupt or locked reminder policy is not silently reset or overwritten", t => {
    const f = fixture(t);

    f.store.setReminderEnabled(ID, false);

    const original = fs.readFileSync(f.file, "utf8");
    const release = acquireConfigLock(f.file);

    try {
        assert.throws(() => f.reopen().beginRun(), { code: "CONFIG_LOCK_BUSY" });
        assert.throws(() => f.reopen().setGlobalEnabled(false), { code: "CONFIG_LOCK_BUSY" });
        assert.equal(fs.readFileSync(f.file, "utf8"), original);
    } finally {
        release();
    }

    for (const invalid of [
        "{ malformed",
        JSON.stringify({ ...f.store.load(), enabled: "yes" }),
        JSON.stringify({ ...f.store.load(), run: -1 })
    ]) {
        // Each iteration starts with the valid fixture state.
        fs.writeFileSync(f.file, invalid);

        assert.throws(() => f.reopen().load());
        assert.throws(() => f.reopen().setGlobalEnabled(true));
        assert.equal(fs.readFileSync(f.file, "utf8"), invalid);

        fs.writeFileSync(f.file, original);
    }

    fs.writeFileSync(f.file, "x".repeat(MAX_POLICY_BYTES + 1));

    assert.throws(() => f.store.load(), /bounded regular file/i);
    assert.throws(() => f.store.beginRun());

    assert.equal(fs.statSync(f.file).size, MAX_POLICY_BYTES + 1);

    fs.writeFileSync(f.file, original);

    assert.equal(f.reopen().beginRun().run, 1);
});