(() => {
    const REFRESH_MS = 100;

    function create({ readTarget, resolveFocusTarget, restoreFocus, presentMatch, clearMatches, canReplace, publishReplacement, replacementNotice }) {
        const $ = id => document.getElementById(id);
        const panel = $("workspaceFindPanel");
        const openButton = $("workspaceFindButton");
        const targetSelect = $("workspaceFindTarget");
        const scopeSelect = $("workspaceFindScope");
        const query = $("workspaceFindQuery");
        const replacement = $("workspaceFindReplacement");
        const replacementRow = $("workspaceFindReplacementRow");
        const replacementToggle = $("workspaceFindReplacementToggle");
        const caseSensitive = $("workspaceFindCase");
        const counter = $("workspaceFindCount");
        const message = $("workspaceFindMessage");
        const previousButton = $("workspaceFindPrevious");
        const nextButton = $("workspaceFindNext");
        const closeButton = $("workspaceFindClose");
        const replaceButton = $("workspaceFindReplace");
        const replaceAllButton = $("workspaceFindReplaceAll");

        const session = window.WorkspaceFindSession.create();

        let timer = null;
        let returnFocus = null;
        let replacing = false;
        let revealPending = false;
        let lastEditor = null;
        let feedback = null;

        function clearFeedback() {
            feedback = null;
        }

        function report(text, kind) {
            const state = session.getState();

            feedback = {
                result: state.result,
                targetId: state.targetId,
                index: state.index,
                text, kind
            };

            message.textContent = text;
            message.dataset.state = kind;
        }

        function restoreFeedback(state) {
            if (!feedback) return;

            if (feedback.result !== state.result ||
                feedback.targetId !== state.targetId ||
                feedback.index !== state.index ||
                state.kind === "output" || !replacing) {
                clearFeedback();
                return;
            }

            // Do not conceal a current execution/preparation lock.
            if (!canReplace()) return;

            message.textContent = [message.textContent, feedback.text]
                .filter(Boolean).join(" · ");

            if (feedback.kind) message.dataset.state = feedback.kind;
        }

        document.addEventListener("focusin", event => {
            if (event.target.closest("#inputDocument, #outputDocument")) {
                lastEditor = event.target;
            }
        });

        function cancelRefresh() {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        }

        function isEditableTarget() {
            return ["input", "output-prefix", "output-suffix"].includes(targetSelect.value);
        }

        function showReplacement() {
            const input = targetSelect.value === "input";
            const editable = isEditableTarget();

            scopeSelect.hidden = !input;
            scopeSelect.disabled = !input;

            replacementToggle.disabled = !editable;
            replacementToggle.setAttribute("aria-expanded", String(editable && replacing));
            replacementRow.hidden = !editable || !replacing;

            replaceButton.disabled = true;
            replaceAllButton.disabled = true;
        }

        function render(state) {
            previousButton.disabled = state.count === 0;
            nextButton.disabled = state.count === 0;

            const eligible = isEditableTarget() && state.kind !== "output" && replacing &&
                state.count > 0 && !state.error && canReplace();

            replaceButton.disabled = !eligible;
            replaceAllButton.disabled = !eligible || !state.complete;

            if (state.error) {
                counter.textContent = "Unavailable";
                message.textContent = state.error;
                message.dataset.state = "error";
                return;
            }

            counter.textContent = !state.query
                ? ""
                : state.count
                    ? `${state.index + 1} of ${state.count.toLocaleString()}${state.complete ? "" : "+"}`
                    : "0 matches";

            message.textContent = !state.complete
                ? "Match limit reached. Results are incomplete."
                : targetSelect.value === "output"
                    ? "Read-only output"
                    : "";

            message.dataset.state = state.complete ? "" : "warning";

            if (isEditableTarget() && state.kind !== "output" && replacing) {
                const note = !canReplace()
                    ? "Replacement is unavailable while the workspace is busy."
                    : replacementNotice(state.kind);

                if (note) {
                    message.textContent = [message.textContent, note]
                        .filter(Boolean).join(" · ");
                }
            }
        }

        function present(state, options = {}) {
            const note = presentMatch(state, options);

            if (note) {
                message.textContent = [message.textContent, note]
                    .filter(Boolean).join(" · ");
            }
        }

        function refreshNow({ reveal = false, preferredMatch = null } = {}) {
            cancelRefresh();

            reveal = reveal || revealPending;
            revealPending = false;

            if (panel.hidden) return null;

            try {
                const target = readTarget(targetSelect.value, scopeSelect.value);

                targetSelect.options[0].textContent = target.inputLabel;
                targetSelect.options[1].textContent = target.outputLabel;

                if (target.kind === "input") {
                    scopeSelect.value = target.scope;

                    for (const option of scopeSelect.options) {
                        option.disabled = !target.supportsFragments &&
                            ["prefix", "suffix"].includes(option.value);
                    }
                }

                let state = session.update(target, query.value, caseSensitive.checked);

                if (state.kind === "output" && preferredMatch &&
                    preferredMatch.targetId === state.targetId &&
                    preferredMatch.query === state.query &&
                    preferredMatch.caseSensitive === state.caseSensitive) {
                    state = session.selectExactRange(
                        preferredMatch.start, preferredMatch.end
                    );
                }

                showReplacement();
                render(state);
                present(state, { reveal });
                restoreFeedback(state);

                return state;
            } catch (error) {
                session.reset();
                clearMatches();
                clearFeedback();

                previousButton.disabled = true;
                nextButton.disabled = true;
                replaceButton.disabled = true;
                replaceAllButton.disabled = true;

                counter.textContent = "Unavailable";
                message.textContent = error.message || String(error);
                message.dataset.state = "error";

                return null;
            }
        }

        function refreshOutput({
            previousText, previousStart, previousEnd,
            nextStart, nextEnd, preserveSelection = false
        } = {}) {
            if (panel.hidden || targetSelect.value !== "output") return;

            const previous = session.getState();
            let preferredMatch = null;

            // The output renderer has already mapped its native
            // selection through any changed ANSI/display projection.
            // Retain that occurrence only if the old selection belonged
            // to Find and the new range is still an exact match.
            if (preserveSelection && previous.kind === "output" &&
                previous.search?.source === previousText &&
                previous.match?.start === previousStart &&
                previous.match?.end === previousEnd &&
                Number.isSafeInteger(nextStart) &&
                Number.isSafeInteger(nextEnd) &&
                nextStart >= 0 && nextEnd > nextStart) {
                preferredMatch = {
                    targetId: previous.targetId,
                    query: previous.query,
                    caseSensitive: previous.caseSensitive,
                    start: nextStart,
                    end: nextEnd
                };
            }

            // Output rendering is already coalesced. Update Find against
            // that exact painted snapshot without a second timer.
            refreshNow({ preferredMatch });
        }

        function requestRefresh() {
            if (panel.hidden) return;

            if (isEditableTarget() && !canReplace()) {
                replaceButton.disabled = true;
                replaceAllButton.disabled = true;
            }

            if (timer !== null) return;

            // Coalesce rapid source and output updates without
            // postponing refresh indefinitely during streaming.
            timer = setTimeout(() => {
                timer = null;
                refreshNow();
            }, REFRESH_MS);
        }

        function onQueryChanged() {
            revealPending = true;
            clearMatches();
            clearFeedback();

            counter.textContent = query.value ? "Searching..." : "";
            previousButton.disabled = true;
            nextButton.disabled = true;
            replaceButton.disabled = true;
            replaceAllButton.disabled = true;
            message.textContent = "";

            requestRefresh();
        }

        function open({ replace = false, target = null } = {}) {
            clearFeedback();
            if (panel.hidden) {
                const active = document.activeElement;

                returnFocus = active === openButton
                    ? lastEditor : active;
            }

            // Ctrl+H on an editable fragment operates on that fragment.
            // Retain the existing input fallback for read-only execution output.
            if (replace && (!target || target === "output")) target = "input";

            if (["input", "output", "output-prefix", "output-suffix"].includes(target)) {
                targetSelect.value = target;
            }

            replacing = replace;
            panel.hidden = false;
            openButton.setAttribute("aria-expanded", "true");

            showReplacement();
            refreshNow({ reveal: true });

            query.focus();
            query.select();
        }

        function close() {
            if (panel.hidden) return;

            cancelRefresh();
            revealPending = false;
            clearMatches();
            clearFeedback();
            panel.hidden = true;
            openButton.setAttribute("aria-expanded", "false");

            session.reset();

            const focus = returnFocus;
            returnFocus = null;

            if (focus?.isConnected && focus.getClientRects().length &&
                focus.closest("#inputDocument, #outputDocument") &&
                !focus.disabled && !focus.closest("[inert]")) {
                focus.focus();
            } else {
                restoreFocus(targetSelect.value);
            }
        }

        function navigate(direction) {
            clearFeedback();

            const state = refreshNow();

            if (!state?.count) return;

            const next = session.move(direction);

            render(next);

            try {
                present(next, { reveal: true, explicit: true });
            } catch (error) {
                clearMatches();
                message.textContent = error.message || String(error);
                message.dataset.state = "error";
            }
        }

        function replaceMatches(all) {
            if (panel.hidden || !isEditableTarget() || !replacing) return;

            clearFeedback();

            // Do not silently apply a newly computed occurrence when the
            // user clicked a replacement belonging to an older result.
            const displayed = session.getState();
            const current = refreshNow();

            if (!current || current.kind === "output" || !isEditableTarget()) return;

            if (!canReplace()) {
                report("Replacement is unavailable while the workspace is busy.", "error");
                return;
            }

            if (displayed.result !== current.result ||
                displayed.index !== current.index ||
                displayed.targetId !== current.targetId) {
                report("Document or search changed. Review the refreshed matches before replacing.", "warning");
                return;
            }

            if (!current.count || (all && !current.complete)) return;

            try {
                const text = replacement.value;
                const plan = window.WorkspaceFindSource.planInputReplacement(
                    current.result, text, all ? null : current.index
                );

                if (!plan.ok) {
                    report(plan.error, "error");
                    return;
                }

                const nextOffset = all ? 0 : current.match.start +
                    window.EditorSource.normalizeEditorText(text).length;

                const publication = plan.changed
                    ? publishReplacement(current, plan)
                    : { ok: true, changed: false };

                if (!publication?.ok) {
                    report(publication?.error || "Replacement was not applied.", "error");
                    return;
                }

                // Closing Find should focus the editor whose canonical
                // undo history owns the replacement.
                if (publication.editor) returnFocus = publication.editor;

                const updated = refreshNow();

                if (updated) {
                    const next = session.selectAtOrAfter(nextOffset);

                    render(next);
                    present(next, { reveal: true });
                }

                let summary = plan.changed
                    ? `Replaced ${plan.changedCount.toLocaleString()} of ${plan.matchedCount.toLocaleString()} occurrences.`
                    : "Replacement is identical. No document changes.";

                if (publication.shared) {
                    summary += current.kind === "input"
                        ? " Shared input fragment updated."
                        : " Shared output fragment updated.";
                }

                report(summary, "");
            } catch (error) {
                report(error.message || String(error), "error");
            }
        }

        replaceButton.addEventListener("click", () => replaceMatches(false));
        replaceAllButton.addEventListener("click", () => replaceMatches(true));

        openButton.addEventListener("click", () => {
            if (panel.hidden) {
                const editor = lastEditor?.isConnected && lastEditor.getClientRects().length
                    ? lastEditor : document.activeElement;

                open({ target: resolveFocusTarget(editor) });
            } else close();
        });

        closeButton.addEventListener("click", close);

        targetSelect.addEventListener("change", () => {
            clearMatches();
            clearFeedback();
            showReplacement();
            refreshNow({ reveal: true });
        });

        scopeSelect.addEventListener("change", () => {
            clearMatches();
            clearFeedback();
            refreshNow({ reveal: true });
        });

        replacementToggle.addEventListener("click", () => {
            clearFeedback();
            replacing = !replacing;
            showReplacement();
            refreshNow();

            if (replacing) replacement.focus();
        });

        query.addEventListener("input", onQueryChanged);

        replacement.addEventListener("input", () => {
            clearFeedback();
            refreshNow();
        });

        caseSensitive.addEventListener("change", () => {
            clearFeedback();
            refreshNow({ reveal: true });
        });

        previousButton.addEventListener("click", () => navigate(-1));
        nextButton.addEventListener("click", () => navigate(1));

        document.addEventListener("keydown", event => {
            if (event.defaultPrevented || event.isComposing ||
                event.keyCode === 229 || event.altKey ||
                document.querySelector("dialog[open]")) return;

            const active = document.activeElement;
            const insidePanel = panel.contains(active);

            const key = event.key.toLowerCase();
            const command = event.ctrlKey || event.metaKey;

            if (command && !event.shiftKey && (key === "f" || key === "h")) {
                const target = insidePanel
                    ? targetSelect.value
                    : resolveFocusTarget(active);

                if (!target) return;

                event.preventDefault();
                event.stopPropagation();

                open({ replace: key === "h", target });
                return;
            }

            if (!panel.hidden && insidePanel && command &&
                !event.shiftKey && event.key === "Enter" &&
                (active === query || active === replacement) &&
                !replacementRow.hidden) {
                event.preventDefault();
                event.stopPropagation();

                if (!event.repeat && !replaceButton.disabled) {
                    replaceMatches(false);
                }

                return;
            }

            if (panel.hidden || command) return;

            if (event.key === "Escape" &&
                (insidePanel || resolveFocusTarget(active))) {
                event.preventDefault();
                event.stopPropagation();
                close();
            } else if (insidePanel && event.key === "Enter" &&
                (active === query || active === replacement)) {
                event.preventDefault();
                event.stopPropagation();

                navigate(event.shiftKey ? -1 : 1);
            }
        }, true);

        return Object.freeze({
            requestRefresh, refreshNow, refreshOutput, open, close,
            getState: session.getState
        });
    }

    window.WorkspaceFindPanel = Object.freeze({ create, REFRESH_MS });
})();