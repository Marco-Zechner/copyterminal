(() => {
    const editors = new WeakMap();

    function attach(textarea, options = {}) {
        if (!(textarea instanceof HTMLTextAreaElement)) {
            throw new Error("LineEditor.attach requires a textarea.");
        }

        if (editors.has(textarea)) {
            const editor = editors.get(textarea);

            if (Object.hasOwn(options, "language")) {
                editor.setLanguage(options.language);
            }

            return editor.wrapper;
        }

        const parent = textarea.parentNode;

        if (!parent) throw new Error("Textarea must be attached to the DOM.");

        textarea.wrap = "off";

        const wrapper = document.createElement("div");
        wrapper.className = "line-editor";

        textarea.classList.forEach(name => wrapper.classList.add(name));

        if (textarea.id) wrapper.classList.add(`line-editor-${textarea.id}`);

        const gutter = document.createElement("div");
        gutter.className = "line-editor-gutter";
        gutter.setAttribute("aria-hidden", "true");

        const numbers = document.createElement("div");
        numbers.className = "line-editor-numbers";
        gutter.append(numbers);

        // Created only for editors that actually request highlighting.
        let layer = null;
        let highlighted = null;
        let language = null;
        let timer = null;
        let revision = 0;
        let requestedText = null;
        let requestedLanguage = null;
        let cachedTokens = null;
        let cachedText = null;
        let cachedLanguage = null;
        let previousLineCount = null;
        let previousFirstLine = null;
        let previousDigits = null;
        let firstLine = 1;
        let minimumDigits = 2;
        let gutterWidth = "38px";
        let disposed = false;
        let composing = false;
        let pendingEdit = null;
        let canonicalUndo = false;
        let pastedText;
        const pathInput = options.pathInput ?? null;
        const managedHighlight = options.managedHighlight === true;
        let projection = null;

        const preserveSource = options.preserveSource === true ||
            Object.hasOwn(options, "source");

        const sourceState = preserveSource
            ? window.EditorState.createState(options.source ?? textarea.value)
            : null;

        if (sourceState && textarea.value !== sourceState.getView()) {
            textarea.value = sourceState.getView();
        }

        parent.insertBefore(wrapper, textarea);
        wrapper.append(gutter, textarea);

        const initiallyHidden = textarea.hidden;

        textarea.hidden = false;
        wrapper.hidden = initiallyHidden;

        if (textarea.classList.contains("agent-module-textarea") &&
            !textarea.classList.contains("agent-module-editor")) {
            const rows = Math.max(1, Number(textarea.rows) || 1);
            wrapper.style.height = `${rows * 21 + 26}px`;
        }

        const diagnosticDecoration = options.diagnostics === true
            ? window.DiagnosticDecoration?.create({ wrapper, textarea, gutter, numbers })
            : null;

        function ensureHighlightLayer() {
            if (layer) return;

            layer = document.createElement("div");
            layer.className = "line-editor-highlight";
            layer.setAttribute("aria-hidden", "true");
            layer.hidden = true;

            highlighted = document.createElement("pre");
            highlighted.className = "line-editor-highlight-content";

            layer.append(highlighted);
            wrapper.insertBefore(layer, textarea);
        }

        function syncScroll() {
            numbers.style.transform = `translateY(${-textarea.scrollTop}px)`;
            diagnosticDecoration?.syncScroll();

            if (highlighted) {
                highlighted.style.transform =
                    `translate(${-textarea.scrollLeft}px, ${-textarea.scrollTop}px)`;
            }
        }

        function hideHighlight() {
            wrapper.classList.remove("syntax-ready");

            if (layer) layer.hidden = true;

            if (highlighted) highlighted.replaceChildren();
        }

        function paintHighlight(fragment) {
            ensureHighlightLayer();
            highlighted.replaceChildren(fragment);
            syncScroll();
            layer.hidden = false;
            wrapper.classList.add("syntax-ready");
        }

        function clearCachedTokens() {
            cachedTokens = null;
            cachedText = null;
            cachedLanguage = null;
        }

        function cancelHighlight() {
            revision++;

            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        }

        function updateHighlight() {
            const text = textarea.value;

            // Collapsed or detached rendered editors must not tokenize
            // documents that the user cannot currently see.
            if (!wrapper.clientWidth || !wrapper.clientHeight) {
                if (requestedText !== null || timer !== null ||
                    wrapper.classList.contains("syntax-ready")) {
                    requestedText = null;
                    requestedLanguage = null;
                    cancelHighlight();
                    hideHighlight();
                }

                return;
            }

            if (requestedText === text && requestedLanguage === language) {
                return;
            }

            requestedText = text;
            requestedLanguage = language;

            cancelHighlight();
            hideHighlight();

            const highlighter = window.SyntaxHighlight;

            if (managedHighlight) {
                if (disposed || composing || !projection || !text ||
                    !highlighter || !highlighter.withinLimits(text)) {
                    return;
                }

                try {
                    const tokens = projection.text === text
                        ? projection.tokens
                        : window.HighlightProjection.reconcileTokens(
                            projection.text, projection.tokens, text
                        );

                    paintHighlight(highlighter.renderTokens(tokens, document, text));
                } catch {
                    hideHighlight();
                }

                return;
            }

            if (disposed || composing || !language || !text || !highlighter ||
                !highlighter.withinLimits(text)) {
                if (!composing) clearCachedTokens();
                return;
            }

            ensureHighlightLayer();

            // Reuse the last valid colors for unchanged source regions.
            // Newly inserted characters use neutral text until tokenization
            // finishes. Never display an outdated textual representation.
            if (cachedTokens && cachedLanguage === language) {
                try {
                    const provisional = window.HighlightProjection.reconcileTokens(
                        cachedText, cachedTokens, text
                    );

                    const fragment = highlighter.renderTokens(provisional, document, text);

                    paintHighlight(fragment);
                } catch {
                    hideHighlight();
                    clearCachedTokens();
                }
            } else {
                clearCachedTokens();
            }

            const currentRevision = revision;

            timer = setTimeout(() => {
                timer = null;

                if (disposed || composing || revision !== currentRevision ||
                    textarea.value !== text || language !== requestedLanguage) {
                    return;
                }

                if (!wrapper.clientWidth || !wrapper.clientHeight) {
                    requestedText = null;
                    return;
                }

                let nextTokens = null;

                const fragment = highlighter.render(
                    text, language, window.Prism, document,
                    tokens => { nextTokens = tokens; }
                );

                if (disposed || revision !== currentRevision ||
                    textarea.value !== text) {
                    return;
                }

                if (!fragment) {
                    hideHighlight();
                    clearCachedTokens();
                    return;
                }

                cachedTokens = nextTokens;
                cachedText = text;
                cachedLanguage = language;

                paintHighlight(fragment);
            }, highlighter.LIMITS.debounceMs);
        }

        let unnumberedRows = new Set();

        function update() {
            if (disposed) return;

            const lineCount = Math.max(1, textarea.value.split(/\r\n|\r|\n/).length);

            const digits = Math.max(minimumDigits, String(firstLine + lineCount - 1).length);

            if (previousLineCount !== lineCount ||
                previousFirstLine !== firstLine || previousDigits !== digits) {
                previousLineCount = lineCount;
                previousFirstLine = firstLine;
                previousDigits = digits;

                gutterWidth = `${digits * 9 + 18 + (diagnosticDecoration ? 14 : 0)}px`;

                numbers.textContent = Array.from({
                    length: lineCount
                }, (_, i) => unnumberedRows.has(i) ? "-" : firstLine + i).join("\n");

                gutter.style.width = gutterWidth;
                gutter.style.flexBasis = gutterWidth;

                wrapper.style.setProperty("--line-editor-gutter-width", gutterWidth);
            }

            syncScroll();
            diagnosticDecoration?.update();
            updateHighlight();
        }

        function setLanguage(nextLanguage) {
            const next = typeof nextLanguage === "string" && nextLanguage
                ? nextLanguage
                : null;

            if (next === language) return;

            language = next;
            updateHighlight();
        }

        function setLineNumbers(start, digits, suppressedRows = []) {
            if (!Number.isSafeInteger(start) || start < 1 ||
                !Number.isSafeInteger(digits) || digits < 2 ||
                !Array.isArray(suppressedRows) ||
                suppressedRows.some(row => !Number.isSafeInteger(row) || row < 0)) {
                throw new RangeError("Invalid editor line numbering.");
            }

            const nextRows = new Set(suppressedRows);
            const sameRows = nextRows.size === unnumberedRows.size &&
                [...nextRows].every(row => unnumberedRows.has(row));

            if (firstLine === start && minimumDigits === digits && sameRows) return;

            firstLine = start;
            minimumDigits = digits;
            unnumberedRows = nextRows;

            // Labels may change without changing the textarea line count.
            previousLineCount = null;

            update();
        }

        function setProjection(nextProjection) {
            if (!managedHighlight || disposed) return;

            if (projection === nextProjection) return;

            projection = nextProjection;
            requestedText = null;

            updateHighlight();
        }

        function updateFileLanguage() {
            setLanguage(window.AgentHighlight.languageForPath(pathInput.value));
        }

        function getValue() {
            if (!sourceState) return textarea.value;

            // Recover programmatic or browser changes without input events.
            if (textarea.value !== sourceState.getView()) {
                sourceState.accept(textarea.value);
            }

            return sourceState.getValue();
        }

        function setValue(value) {
            if (typeof value !== "string") {
                throw new TypeError("Editor value must be text.");
            }

            const previousSource = getValue();
            const view = sourceState ? sourceState.setValue(value) : value;

            if (value !== previousSource) canonicalUndo = false;

            if (textarea.value !== view) textarea.value = view;

            pendingEdit = null;
            pastedText = undefined;

            update();
        }

        function capture() {
            if (!sourceState || disposed) {
                throw new Error("Editor does not support canonical document captures.");
            }

            getValue();

            return sourceState.capture();
        }

        function matchesCapture(captured) {
            if (!sourceState || disposed || composing) return false;

            getValue();

            return sourceState.matchesCapture(captured);
        }

        function currentViewport() {
            return {
                start: textarea.selectionStart,
                end: textarea.selectionEnd,
                direction: textarea.selectionDirection,
                scrollTop: textarea.scrollTop,
                scrollLeft: textarea.scrollLeft
            };
        }

        function displayCanonicalSource(view, viewport, inputType) {
            if (textarea.value !== view) textarea.value = view;

            pendingEdit = null;
            pastedText = undefined;

            textarea.setSelectionRange(
                Math.min(viewport.start, view.length),
                Math.min(viewport.end, view.length),
                viewport.direction
            );

            textarea.scrollTop = viewport.scrollTop;
            textarea.scrollLeft = viewport.scrollLeft;

            update();

            // Notify the existing workspace, highlighting and diagnostic
            // listeners without reconstructing the exact source from its view.
            textarea.dispatchEvent(new InputEvent("input", {
                bubbles: true,
                inputType
            }));
        }

        function applyExact(value, captured) {
            if (!matchesCapture(captured)) {
                return {
                    ok: false,
                    changed: false,
                    error: "Editor document changed or is unavailable for publication."
                };
            }

            const viewport = currentViewport();
            const result = sourceState.applyExact(value, captured);

            if (!result.ok || !result.changed) return result;

            canonicalUndo = true;

            displayCanonicalSource(result.view, viewport, "insertReplacementText");

            return result;
        }

        function moveCanonicalHistory(direction) {
            if (!canonicalUndo || !sourceState || disposed ||
                composing || textarea.readOnly || textarea.disabled) {
                return false;
            }

            getValue();

            const viewport = currentViewport();
            const result = direction === "undo" ? sourceState.undo() : sourceState.redo();

            if (result.changed) {
                displayCanonicalSource(result.view, viewport,
                    direction === "undo" ? "historyUndo" : "historyRedo");
            }

            // Do not fall back to a potentially stale native undo stack,
            // including when the canonical history boundary is reached.
            return true;
        }

        function onKeyDown(event) {
            if (!canonicalUndo || event.defaultPrevented ||
                event.altKey || !(event.ctrlKey || event.metaKey) ||
                event.isComposing || composing) return;

            const key = event.key.toLowerCase();
            let direction = null;

            if (key === "z") direction = event.shiftKey ? "redo" : "undo";
            else if (key === "y" && !event.shiftKey) direction = "redo";

            if (direction && moveCanonicalHistory(direction)) {
                event.preventDefault();
                event.stopPropagation();
            }
        }

        function onPaste(event) {
            pastedText = event.clipboardData?.getData("text/plain");
        }

        function onBeforeInput(event) {
            if (canonicalUndo && event.cancelable &&
                (event.inputType === "historyUndo" || event.inputType === "historyRedo")) {
                if (moveCanonicalHistory(event.inputType === "historyUndo" ? "undo" : "redo")) {
                    event.preventDefault();
                    return;
                }
            }

            pendingEdit = {
                inputType: event.inputType,
                start: textarea.selectionStart,
                end: textarea.selectionEnd,
                insertedText: event.inputType === "insertFromPaste"
                    ? pastedText
                    : undefined
            };

            pastedText = undefined;
        }

        function onInput(event) {
            const edit = pendingEdit ?? {
                inputType: event.inputType,
                insertedText: event.inputType === "insertFromPaste"
                    ? pastedText
                    : undefined
            };

            pendingEdit = null;
            pastedText = undefined;

            if (canonicalUndo && sourceState &&
                (edit.inputType === "historyUndo" || edit.inputType === "historyRedo") &&
                textarea.value !== sourceState.getView()) {
                // Defensive fallback for native undo events that cannot be
                // cancelled. Never adopt content from an obsolete native stack.
                textarea.value = sourceState.getView();
                moveCanonicalHistory(edit.inputType === "historyUndo" ? "undo" : "redo");
            } else {
                sourceState?.accept(textarea.value, edit);
            }

            update();
        }

        function onCompositionStart() {
            composing = true;
            cancelHighlight();
            hideHighlight();
        }

        function onCompositionEnd() {
            composing = false;
            requestedText = null;
            getValue();
            update();
        }

        function dispose() {
            if (disposed) return;

            disposed = true;
            resizeObserver.disconnect();
            options.onDispose?.();
            cancelHighlight();
            hideHighlight();
            clearCachedTokens();
            diagnosticDecoration?.clear();
            projection = null;

            textarea.removeEventListener("input", onInput);
            textarea.removeEventListener("keydown", onKeyDown);
            textarea.removeEventListener("scroll", syncScroll);
            textarea.removeEventListener("paste", onPaste);
            textarea.removeEventListener("beforeinput", onBeforeInput);
            textarea.removeEventListener("compositionstart", onCompositionStart);
            textarea.removeEventListener("compositionend", onCompositionEnd);
            pathInput?.removeEventListener("input", updateFileLanguage);

            const currentParent = wrapper.parentNode;

            if (currentParent) {
                textarea.hidden = wrapper.hidden;
                currentParent.insertBefore(textarea, wrapper);
                wrapper.remove();
            }

            editors.delete(textarea);
        }

        textarea.addEventListener("input", onInput);
        textarea.addEventListener("scroll", syncScroll, { passive: true });
        textarea.addEventListener("compositionstart", onCompositionStart);
        textarea.addEventListener("compositionend", onCompositionEnd);

        if (sourceState) {
            textarea.addEventListener("keydown", onKeyDown);
            textarea.addEventListener("paste", onPaste);
            textarea.addEventListener("beforeinput", onBeforeInput);
        }

        // Observe layout changes so collapsed editors start highlighting
        // when expanded, including editors initially built off-document.
        const resizeObserver = new ResizeObserver(() => {
            if (disposed) return;
            syncScroll();
            updateHighlight();
        });

        resizeObserver.observe(wrapper);

        const editor = {
            wrapper, update, setLanguage, setProjection, setLineNumbers,
            getValue, setValue, dispose,
            capture, matchesCapture, applyExact,
            undo: () => moveCanonicalHistory("undo"),
            redo: () => moveCanonicalHistory("redo"),
            setDiagnostics: (text, diagnostics) => diagnosticDecoration?.setDiagnostics(text, diagnostics)
        };

        editors.set(textarea, editor);

        if (pathInput) {
            pathInput.addEventListener("input", updateFileLanguage);
            language = window.AgentHighlight.languageForPath(pathInput.value);
        } else {
            language = options.language ?? null;
        }

        update();

        return wrapper;
    }

    function attachComparison(before, after, { beforeSource, afterSource, pathInput }) {
        const highlighter = window.SyntaxHighlight;
        const projection = window.HighlightProjection;

        let disposed = false;
        let timer = null;
        let previous = null;
        let observer = null;

        function cancel() {
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
        }

        function cleanup() {
            if (disposed) return;

            disposed = true;
            cancel();
            observer?.disconnect();

            before.removeEventListener("input", schedule);
            after.removeEventListener("input", schedule);
            pathInput.removeEventListener("input", schedule);
        }

        const beforeWrapper = attach(before, {
            source: beforeSource,
            managedHighlight: true,
            onDispose: cleanup
        });

        const afterWrapper = attach(after, {
            source: afterSource,
            managedHighlight: true,
            onDispose: cleanup
        });

        function visible() {
            return (beforeWrapper.clientWidth && beforeWrapper.clientHeight) ||
                (afterWrapper.clientWidth && afterWrapper.clientHeight);
        }

        function snapshot() {
            return {
                before: before.value,
                after: after.value,
                language: window.AgentHighlight.languageForPath(pathInput.value)
            };
        }

        function same(a, b) {
            return a && b && a.before === b.before &&
                a.after === b.after && a.language === b.language;
        }

        function schedule() {
            if (disposed) return;

            cancel();

            if (!visible()) return;

            const next = snapshot();

            if (same(previous, next)) return;

            timer = setTimeout(() => {
                timer = null;

                if (disposed || !visible()) return;

                if (!same(next, snapshot())) {
                    schedule();
                    return;
                }

                try {
                    const oldWithinLimits = highlighter.withinLimits(next.before);
                    const newWithinLimits = highlighter.withinLimits(next.after);

                    const tokenize = text =>
                        highlighter.tokenize(text, next.language, window.Prism) ?? [text];

                    const oldTokens = oldWithinLimits ? tokenize(next.before) : null;
                    const newTokens = newWithinLimits ? tokenize(next.after) : null;

                    const compared = oldTokens && newTokens
                        ? projection.highlightReplacement(oldTokens, newTokens)
                        : { before: oldTokens, after: newTokens };

                    function replacementProjection(text, tokens) {
                        return tokens
                            ? { text, tokens: [{ type: "replace-payload", content: tokens }] }
                            : null;
                    }

                    setProjection(before, replacementProjection(next.before, compared.before));
                    setProjection(after, replacementProjection(next.after, compared.after));

                    previous = next;
                } catch {
                    setProjection(before, null);
                    setProjection(after, null);
                }
            }, highlighter.LIMITS.debounceMs);
        }

        before.addEventListener("input", schedule);
        after.addEventListener("input", schedule);
        pathInput.addEventListener("input", schedule);

        observer = new ResizeObserver(schedule);
        observer.observe(beforeWrapper);
        observer.observe(afterWrapper);

        schedule();
    }

    function getContainer(textarea) {
        return editors.get(textarea)?.wrapper ?? textarea.closest(".line-editor") ?? textarea;
    }

    function refresh(textarea) {
        editors.get(textarea)?.update();
    }

    function setLanguage(textarea, language) {
        editors.get(textarea)?.setLanguage(language);
    }

    function detach(textarea) {
        editors.get(textarea)?.dispose();
    }

    function getValue(textarea) {
        const editor = editors.get(textarea);

        return editor ? editor.getValue() : textarea.value;
    }

    function setValue(textarea, value) {
        const editor = editors.get(textarea);

        if (editor) editor.setValue(value);
        else textarea.value = value;
    }

    function requireEditor(textarea) {
        const editor = editors.get(textarea);

        if (!editor) throw new Error("Editor is not attached.");

        return editor;
    }

    function capture(textarea) {
        return requireEditor(textarea).capture();
    }

    function matchesCapture(textarea, captured) {
        return editors.get(textarea)?.matchesCapture(captured) ?? false;
    }

    function applyExact(textarea, value, captured) {
        return requireEditor(textarea).applyExact(value, captured);
    }

    function undo(textarea) {
        return editors.get(textarea)?.undo() ?? false;
    }

    function redo(textarea) {
        return editors.get(textarea)?.redo() ?? false;
    }

    function setProjection(textarea, projection) {
        editors.get(textarea)?.setProjection(projection);
    }

    function setLineNumbers(textarea, firstLine, digits, suppressedRows = []) {
        editors.get(textarea)?.setLineNumbers(firstLine, digits, suppressedRows);
    }

    function setDiagnostics(textarea, text, diagnostics = []) {
        editors.get(textarea)?.setDiagnostics(text, diagnostics);
    }

    window.LineEditor = {
        attach, attachComparison, getContainer, refresh, setLanguage, setProjection, setLineNumbers,
        detach, getValue, setValue, setDiagnostics,
        capture, matchesCapture, applyExact, undo, redo
    };
})();