(() => {
    function open(document, target, { getTarget, setIncluded }) {
        if (!target?.report?.entries.length || document.getElementById("reminderViewer")) return false;

        function isCurrent() {
            const current = getTarget();
            return current?.id === target.id && current.report === target.report;
        }

        if (!isCurrent()) return false;

        function element(tag, text = "") {
            const node = document.createElement(tag);
            node.textContent = text;
            return node;
        }

        const dialog = element("dialog");
        dialog.id = "reminderViewer";
        dialog.setAttribute("aria-labelledby", "reminderViewerTitle");

        Object.assign(dialog.style, {
            width: "min(820px, calc(100vw - 48px))",
            maxHeight: "calc(100vh - 48px)",
            boxSizing: "border-box",
            overflow: "auto",
            padding: "20px",
            borderRadius: "8px",
            colorScheme: "dark",
            background: "#15171c",
            color: "#e5e7eb",
            border: "1px solid #525866"
        });

        const title = element("h2", "Contextual reminders");
        title.id = "reminderViewerTitle";
        title.style.marginTop = "0";

        const description = element("p",
            "Advisory guidance recorded for this execution. Inclusion applies only to copied output from this History entry; it does not change execution results, installed guidance, reminder settings or cooldowns.");

        dialog.append(title, description);

        const excluded = new Set(target.excludedIds);
        const status = element("p");
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");

        function updateStatus() {
            status.textContent = `${target.report.entries.length - excluded.size} of ${target.report.entries.length} reminders included in Copy.`;
        }

        for (const entry of target.report.entries) {
            const section = element("section");
            section.dataset.reminderId = entry.id;

            Object.assign(section.style, {
                padding: "14px", margin: "12px 0",
                background: "#20242c", border: "1px solid #424956",
                borderRadius: "6px", overflowWrap: "anywhere"
            });

            const heading = element("h3", entry.id);
            heading.style.marginTop = "0";

            const trigger = element("p",
                `Invocation ${entry.trigger.ordinal} · ${entry.trigger.tool} · ${entry.trigger.operation}`);

            const reason = element("p", entry.trigger.reason);
            const suggestions = element("p", `Suggested tools: ${entry.trigger.suggestedTools.join(", ")}`);
            const metadata = element("p",
                `Priority: ${entry.priority} · Cooldown: ${entry.cooldownRuns} runs · ${entry.bytes} bytes`);

            metadata.title = `Recorded SHA-256: ${entry.sha256}`;

            // Guidance is untrusted descriptive text. Never interpret it
            // as HTML, executable markup, or an authorization instruction.
            const guidance = element("pre", entry.content);
            guidance.setAttribute("aria-label", `Retained guidance for ${entry.id}`);

            Object.assign(guidance.style, {
                whiteSpace: "pre-wrap", overflowWrap: "anywhere",
                userSelect: "text", maxHeight: "240px", overflow: "auto",
                padding: "12px", background: "#101216",
                borderRadius: "4px", margin: "12px 0"
            });

            const label = element("label");
            const checkbox = element("input");

            checkbox.type = "checkbox";
            checkbox.checked = !excluded.has(entry.id);
            checkbox.dataset.reminderInclude = entry.id;
            checkbox.setAttribute("aria-label", `Include ${entry.id} in copied output`);

            label.append(checkbox, element("span", " Include in copied output"));

            checkbox.addEventListener("change", () => {
                if (!dialog.open || !isCurrent()) {
                    if (dialog.open) dialog.close();
                    return;
                }

                const included = checkbox.checked;

                try {
                    if (setIncluded(entry.id, included) !== true) {
                        dialog.close();
                        return;
                    }

                    if (included) excluded.delete(entry.id);
                    else excluded.add(entry.id);

                    updateStatus();
                } catch {
                    checkbox.checked = !excluded.has(entry.id);
                    status.textContent = "Could not update this History entry.";
                }
            });

            section.append(heading, trigger, reason, suggestions, metadata, guidance, label);
            dialog.append(section);
        }

        if (target.report.limited) {
            dialog.append(element("p", "Reminder evaluation reached a configured limit."));
        }

        if (target.report.diagnostics.length) {
            const details = element("details");
            details.append(element("summary", "Evaluation diagnostics"));
            const list = element("ul");

            for (const item of target.report.diagnostics) {
                list.append(element("li", item.id ? `${item.code}: ${item.id}` : item.code));
            }

            details.append(list);
            dialog.append(details);
        }

        const close = element("button", "Close");
        close.id = "reminderViewerClose";
        close.type = "button";
        close.addEventListener("click", () => dialog.close());

        dialog.addEventListener("close", () => dialog.remove(), { once: true });

        updateStatus();
        dialog.append(status, close);
        document.body.append(dialog);

        try {
            dialog.showModal();
            close.focus();
            return true;
        } catch {
            dialog.remove();
            return false;
        }
    }

    const api = Object.freeze({ open });

    if (typeof module === "object" && module.exports) module.exports = api;
    else window.ReminderViewer = api;
})();