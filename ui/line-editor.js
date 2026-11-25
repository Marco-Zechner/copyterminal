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
        let gutterWidth = "38px";
        let disposed = false;
        let composing = false;
        let pendingEdit = null;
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

        function update() {
            if (disposed) return;

            const lineCount = Math.max(1, textarea.value.split(/\r\n|\r|\n/).length);

            if (previousLineCount !== lineCount) {
                previousLineCount = lineCount;

                const digits = Math.max(2, String(lineCount).length);
                gutterWidth = `${digits * 9 + 18}px`;

                numbers.textContent = Array.from({
                    length: lineCount
                }, (_, i) => i + 1).join("\n");

                gutter.style.width = gutterWidth;
                gutter.style.flexBasis = gutterWidth;

                wrapper.style.setProperty("--line-editor-gutter-width", gutterWidth);
            }

            syncScroll();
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

            const view = sourceState ? sourceState.setValue(value) : value;

            if (textarea.value !== view) textarea.value = view;

            pendingEdit = null;
            pastedText = undefined;

            update();
        }

        function onPaste(event) {
            pastedText = event.clipboardData?.getData("text/plain");
        }

        function onBeforeInput(event) {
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

            sourceState?.accept(textarea.value, edit);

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
            cancelHighlight();
            hideHighlight();
            clearCachedTokens();
            projection = null;

            textarea.removeEventListener("input", onInput);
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
            wrapper, update, setLanguage, setProjection, getValue, setValue, dispose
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

    function setProjection(textarea, projection) {
        editors.get(textarea)?.setProjection(projection);
    }

    window.LineEditor = {
        attach, getContainer, refresh, setLanguage, setProjection,
        detach, getValue, setValue
    };
})();