(function () {
    const KINDS = Object.freeze(["tools", "skills", "reminders"]);

    const LABELS = Object.freeze({
        tools: "Tools",
        skills: "Skills",
        reminders: "Reminders"
    });

    const STATUS_LABELS = Object.freeze({
        "metadata-ready": "Metadata valid",
        "definition-ready": "Definition valid",
        "invalid-definition": "Invalid tool definition",
        "platform-unavailable": "Unavailable on this platform",
        untrusted: "Untrusted",
        enabled: "Approved - fingerprint matches",
        disabled: "Disabled - approval cleared",
        changed: "Changed - approval cleared",
        unavailable: "Unavailable for verification",
        invalid: "Invalid",
        conflict: "Duplicate identity",
        reserved: "Reserved name"
    });

    function createReviewOutput(document, api) {
        const dialog = document.createElement("dialog");
        dialog.id = "extensionReviewOutput";
        dialog.setAttribute("aria-labelledby", "extensionReviewTitle");
        Object.assign(dialog.style, {
            width: "min(900px, calc(100vw - 48px))", maxHeight: "calc(100vh - 48px)",
            padding: "20px", borderRadius: "8px", colorScheme: "dark",
            background: "#15171c", color: "#e5e7eb", border: "1px solid #525866"
        });

        function element(tag, id, text = "") {
            const node = document.createElement(tag);
            node.id = id;
            node.textContent = text;
            return node;
        }

        const title = element("h2", "extensionReviewTitle");
        const description = element("p", "extensionReviewDescription",
            "Review prompt only. No tool was executed or approved. Separate from execution output and History.");
        const output = element("textarea", "extensionReviewText");
        output.readOnly = true;
        output.wrap = "off";
        output.setAttribute("aria-label", "Complete tool Review prompt");
        Object.assign(output.style, {
            display: "block", width: "100%", height: "min(52vh, 500px)",
            boxSizing: "border-box", resize: "vertical", fontFamily: "monospace",
            background: "#101216", color: "inherit"
        });

        const status = element("div", "extensionReviewStatus");
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        status.style.margin = "12px 0";
        const copy = element("button", "extensionReviewCopy", "Copy prompt");
        const close = element("button", "extensionReviewClose", "Close");
        copy.type = close.type = "button";
        close.style.marginLeft = "8px";

        let current = null;

        copy.addEventListener("click", async () => {
            if (!dialog.open || !current || copy.disabled) return;

            const shown = current;
            copy.disabled = true;

            try {
                const result = await api.copy(shown.prompt);
                if (result?.ok !== true) throw new Error(result?.error || "Clipboard copy failed.");
                if (current === shown && dialog.open) status.textContent = "Review prompt copied.";
            } catch (error) {
                if (current === shown && dialog.open) status.textContent = `Copy failed: ${error.message}`;
            } finally {
                if (current === shown && dialog.open) copy.disabled = false;
            }
        });

        close.addEventListener("click", () => dialog.close());
        dialog.addEventListener("close", () => {
            if (dialog.open) return;
            current = null;
            output.value = title.textContent = status.textContent = "";
        });
        dialog.append(title, description, output, status, copy, close);
        document.body.append(dialog);

        return function presentReview(result) {
            if (result?.copied !== true || typeof result.prompt !== "string"
                || !result.prompt.trim() || typeof result.id !== "string"
                || !["security-audit", "improvement", "repair"].includes(result.mode)) {
                throw new Error("Missing verified Review output.");
            }

            // The textarea can normalize line endings; copy the original.
            current = Object.freeze({ prompt: result.prompt });
            title.textContent = `Tool Review: ${result.id} (${result.mode})`;
            output.value = result.prompt;
            output.scrollTop = output.scrollLeft = 0;
            copy.disabled = false;
            status.textContent = "Review prompt copied automatically.";
            if (!dialog.open) dialog.showModal();
            close.focus();
        };
    }

    function createExtensionMenu(document, api, { presentReview = () => {} } = {}) {
        const panel = document.getElementById("extensionPanel");
        const groups = document.getElementById("extensionGroups");
        const refreshButton = document.getElementById("refreshExtensions");
        const status = document.getElementById("extensionStatus");

        let busy = false;
        let controls = [];

        groups.style.overflowWrap = "anywhere";

        function element(tag, text = "", className = "") {
            const node = document.createElement(tag);

            if (className) node.className = className;

            node.textContent = text;

            return node;
        }

        function setStatus(message, state) {
            status.textContent = message;
            status.dataset.state = state;
        }

        function syncControls() {
            refreshButton.disabled = busy;

            for (const { button, available } of controls) {
                button.disabled = busy || !available;
            }
        }

        function button(label, available, action) {
            const node = element("button", label);

            node.type = "button";
            node.addEventListener("click", action);

            controls.push({ button: node, available });

            return node;
        }

        function check(result) {
            if (!result?.ok) {
                throw new Error(result?.error || "Extension management failed.");
            }

            return result;
        }

        function diagnosticText(diagnostic) {
            return [diagnostic.code, diagnostic.relativePath || diagnostic.file, diagnostic.message]
                .filter(Boolean).join(" - ");
        }

        function render(result) {
            const { settings, catalogs, toolMenu, reminderMenu } = result;

            if (!toolMenu || !Array.isArray(toolMenu.rows)) {
                throw new Error("Missing tool management snapshot.");
            }

            controls = [];
            groups.replaceChildren();

            for (const kind of KINDS) {
                const catalog = kind === "tools" ? { ...toolMenu, entries: toolMenu.rows }
                    : kind === "reminders" && reminderMenu ? { ...catalogs.reminders, entries: reminderMenu.entries }
                    : catalogs[kind];
                const section = element("section", "", "allowed-roots-body extension-section");

                section.setAttribute("aria-label", LABELS[kind]);
                section.append(element("div", LABELS[kind], "allowed-roots-heading"));

                const location = settings.roots[kind];
                const locationType = settings.overrides[kind] === null ? "Default" : "Custom";
                const locationLabel = element("div", `${locationType}: ${location}`, "side-card-text extension-location");

                locationLabel.title = location;
                section.append(locationLabel);

                const locationActions = element("div", "", "extension-location-actions");
                locationActions.append(
                    button("Choose folder...", true, () => change(kind, "chooseExtensionRoot")),
                    button("Create folder", catalogs[kind].status === "missing", () => change(kind, "createExtensionRoot")),
                    button("Reset", settings.overrides[kind] !== null, () => change(kind, "resetExtensionRoot"))
                );
                if (kind === "skills" || kind === "reminders") {
                    const restore = button("Restore defaults", settings.overrides[kind] === null,
                        () => run(async () => {
                            const result = check(await api.restoreExtensionDefaults(kind));
                            if (!Array.isArray(result.defaultProvisioning?.entries) || !result.defaultProvisioning.entries.length) {
                                throw new Error("Missing default restoration outcomes.");
                            }
                            return result;
                        }, "Restoring missing defaults..."));
                    restore.title = "Install missing shipped defaults without replacing existing extensions. Available for the default storage location.";
                    locationActions.append(restore);
                }
                section.append(locationActions);
                if (kind === "reminders") {
                    const policy = reminderMenu?.policy;
                    if (policy) {
                        const actions = element("div", "", "extension-location-actions");
                        const toggle = button(policy.enabled ? "Disable all reminders" : "Enable all reminders", true,
                            () => run(async () => check(await api.setReminderPolicy({ enabled: !policy.enabled })), "Updating reminder policy..."));
                        toggle.setAttribute("role", "switch");
                        toggle.setAttribute("aria-checked", String(policy.enabled));
                        toggle.setAttribute("aria-label", "Contextual reminders");
                        actions.append(toggle);
                        section.append(actions);
                    } else {
                        section.append(element("div", "Reminder settings unavailable.", "extension-diagnostic"));
                    }
                }

                if (kind === "tools" && catalogs.tools.status === "missing" && catalog.status !== "missing") {
                    section.append(element("div", "Standalone Tools folder does not exist.", "side-card-text"));
                }

                if (catalog.status === "missing") {
                    section.append(element("div", "Folder does not exist.", "side-card-text"));
                } else if (!catalog.complete) {
                    section.append(element("div", "Discovery incomplete. No catalog available.", "side-card-text"));
                } else if (catalog.entries.length === 0) {
                    section.append(element("div", "No extensions discovered.", "side-card-text"));
                } else {
                    section.append(element("div", `${catalog.entries.length} discovered`, "side-card-text extension-count"));
                }

                for (const diagnostic of catalog.diagnostics) {
                    section.append(element("div", diagnosticText(diagnostic), "side-card-text"));
                }

                const list = element("div", "", "allowed-roots-list extension-entry-list");

                list.setAttribute("role", "list");
                list.setAttribute("aria-label", `Discovered ${kind}`);

                for (const entry of catalog.entries) {
                    const item = element("div", "", "side-card-text extension-entry");
                    const isTool = kind === "tools";
                    const name = element("strong", (isTool || kind === "reminders" ? entry.id ?? entry.manifest?.id : entry.manifest?.id) ?? entry.relativePath);
                    const validation = isTool ? entry.definitionStatus : entry.status;

                    item.setAttribute("role", "listitem");
                    item.title = entry.directory;
                    const badges = element("div", "", "extension-badges");
                    const validationLabel = kind === "reminders" && validation === "invalid-definition"
                        ? "Invalid reminder definition" : STATUS_LABELS[validation] ?? validation;
                    const validationBadge = element("span", validationLabel, "extension-badge");
                    validationBadge.dataset.state = validation;
                    badges.append(validationBadge);
                    item.append(name, badges);
                    if (entry.relativePath !== name.textContent) item.append(element("div", entry.relativePath, "extension-relative-path"));

                    if (kind === "skills" && entry.status === "metadata-ready") {
                        const count = toolMenu.rows.filter(row => row.origin?.kind === "skill"
                            && row.origin.skillDirectory === entry.directory
                            && row.origin.skillId === entry.manifest?.id).length;
                        const message = toolMenu.complete ? `Associated tools: ${count}${count ? " (manage under Tools)" : ""}`
                            : "Associated-tool discovery incomplete.";
                        item.append(element("div", message, "extension-relative-path"));
                    }

                    if (isTool) {
                        if (entry.origin?.kind === "skill") {
                            item.dataset.toolOrigin = "skill";
                            const ownerBadge = element("span", `Skill: ${entry.origin.skillId}`, "extension-badge");
                            ownerBadge.dataset.state = "metadata-ready";
                            ownerBadge.title = entry.origin.skillDirectory;
                            badges.append(ownerBadge);
                            item.append(element("div", `Source: Skill ${entry.origin.skillId}`, "extension-relative-path"));
                        } else if (entry.origin?.kind === "standalone") {
                            item.dataset.toolOrigin = "standalone";
                            item.append(element("div", "Source: Standalone Tools", "extension-relative-path"));
                        }
                        if (entry.id) item.dataset.toolId = entry.id;
                        item.dataset.trustState = entry.state;

                        if (entry.state !== validation) {
                            const trustBadge = element("span", STATUS_LABELS[entry.state] ?? entry.state, "extension-badge");
                            trustBadge.dataset.state = entry.state;
                            badges.append(trustBadge);
                        }

                        if (entry.error) item.append(element("div", entry.error, "extension-diagnostic"));

                        if (entry.selectionId) {
                            const enabled = entry.state === "enabled";
                            const manage = method => run(async () => check(await api[method](entry.selectionId)), "Verifying tool installation...");
                            if (entry.canReview) item.append(button("Review", true, () => manage("reviewExtensionTool")));

                            if (entry.canEnable || entry.canDisable) {
                                const toggle = button(enabled ? "Disable" : "Enable", enabled ? entry.canDisable : entry.canEnable,
                                    () => manage(enabled ? "disableExtensionTool" : "enableExtensionTool"));

                                toggle.setAttribute("role", "switch");
                                toggle.setAttribute("aria-checked", String(enabled));
                                toggle.setAttribute("aria-label", `Approval for ${entry.id}`);
                                item.append(toggle);
                            }
                        }
                    }

                    if (kind === "reminders" && entry.status === "definition-ready" && entry.definition) {
                        const policy = reminderMenu?.policy;
                        item.dataset.reminderId = entry.id;
                        item.append(element("div", `Detector: ${entry.definition.detector} · Priority: ${entry.definition.priority} · Cooldown: ${entry.definition.cooldownRuns} runs`, "extension-relative-path"));
                        if (policy) {
                            const enabled = !policy.disabledIds.includes(entry.id);
                            item.append(element("div", !enabled ? "Individually disabled"
                                : policy.enabled ? "Enabled" : "Enabled individually; globally disabled", "extension-relative-path"));
                            const toggle = button(enabled ? "Disable reminder" : "Enable reminder", true,
                                () => run(async () => check(await api.setReminderPolicy({ id: entry.id, enabled: !enabled })), "Updating reminder policy..."));
                            toggle.setAttribute("role", "switch");
                            toggle.setAttribute("aria-checked", String(enabled));
                            toggle.setAttribute("aria-label", `Reminder ${entry.id}`);
                            item.append(toggle);
                        }
                    }

                    for (const diagnostic of entry.diagnostics) {
                        item.append(element("div", diagnosticText(diagnostic), "extension-diagnostic"));
                    }

                    list.append(item);
                }

                section.append(list);
                groups.append(section);
            }

            syncControls();
        }

        async function run(operation, message) {
            if (busy) return;

            busy = true;
            syncControls();
            setStatus(message, "loading");

            try {
                const outcome = await operation();

                if (outcome?.copied === true) presentReview(outcome);

                const result = check(await api.loadExtensions());

                render(result);

                const incomplete = !result.toolMenu.complete || KINDS.some(kind => !result.catalogs[kind].complete);
                let prefix = "";
                let restorationIncomplete = false;

                if (outcome?.defaultProvisioning) {
                    const entries = outcome.defaultProvisioning.entries;
                    const installed = entries.filter(entry => entry.status === "installed");
                    const preserved = entries.filter(entry => entry.status === "existing-identity");
                    const unresolved = entries.filter(entry => !["installed", "existing-identity"].includes(entry.status));

                    restorationIncomplete = unresolved.length > 0;
                    prefix = `Default restoration: ${installed.length} installed, ${preserved.length} existing preserved. `;

                    if (installed.length) {
                        prefix += `Installed: ${installed.map(entry => entry.id).join(", ")}. `;
                    }

                    if (unresolved.length) {
                        const labels = {
                            occupied: "destination occupied; existing files preserved",
                            deferred: "deferred",
                            failed: "installation failed; retained files may remain",
                            "custom-root": "custom storage location"
                        };

                        const details = unresolved.map(entry => {
                            const label = Object.hasOwn(labels, entry.status) ? labels[entry.status] : "unresolved outcome";
                            return `${entry.id}: ${label}${entry.message ? ` (${entry.message})` : ""}`;
                        });

                        prefix += `Not restored: ${details.join("; ")}. `;
                    }
                } else if (outcome?.cancelled) {
                    prefix = outcome.id ? "Approval cancelled. " : "Selection cancelled. ";
                } else if (outcome?.copied) {
                    prefix = `Tool Review prompt copied (${outcome.mode}). `;
                } else if (outcome?.state === "enabled") {
                    prefix = "Approval saved. Tool available after Agent registry verification. ";
                } else if (outcome?.state === "disabled") {
                    prefix = "Tool disabled. Approval cleared. ";
                }

                setStatus(prefix + (incomplete
                    ? "Discovery incomplete. Inspect the reported diagnostics."
                    : "Discovery and trust status updated."),
                    incomplete || restorationIncomplete ? "error" : "success");
            } catch (error) {
                // Do not continue presenting old paths or candidates as current
                // after a failed settings operation or discovery refresh.
                controls = [];
                groups.replaceChildren();
                setStatus(`Extension management failed: ${error.message}`, "error");
            } finally {
                busy = false;
                syncControls();
            }
        }

        function refresh() {
            return run(() => null, "Discovering extensions...");
        }

        function change(kind, method) {
            return run(async () => check(await api[method](kind)), "Updating extension location...");
        }

        panel.addEventListener("toggle", () => {
            if (panel.open) return refresh();
        });

        refreshButton.addEventListener("click", refresh);

        return Object.freeze({ refresh });
    }

    if (typeof module === "object" && module.exports) {
        module.exports = { createExtensionMenu, createReviewOutput };
    } else {
        const stylesheet = document.createElement("link");
        stylesheet.rel = "stylesheet";
        stylesheet.href = "extension-menu.css";
        document.head.append(stylesheet);
        createExtensionMenu(document, window.copyTerminal, {
            presentReview: createReviewOutput(document, window.copyTerminal)
        });
    }
})();