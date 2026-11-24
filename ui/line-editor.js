(() => {
    const editors = new WeakMap();
    function attach(textarea) {
        if (!(textarea instanceof HTMLTextAreaElement)) {
            throw new Error("LineEditor.attach requires a textarea.");
        }
        textarea.wrap = "off";
        if (editors.has(textarea)) return editors.get(textarea).wrapper;
        const parent = textarea.parentNode;
        if (!parent) throw new Error("Textarea must be attached to the DOM.");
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
        function update() {
            const lineCount = Math.max(1, textarea.value.split(/\r\n|\r|\n/).length);
            const digits = Math.max(2, String(lineCount).length);
            const gutterWidth = `${digits * 9 + 18}px`;
            numbers.textContent = Array.from({ length: lineCount }, (_, i) => i + 1).join("\n");
            gutter.style.width = gutterWidth;
            gutter.style.flexBasis = gutterWidth;
            numbers.style.transform = `translateY(${-textarea.scrollTop}px)`;
        }
        textarea.addEventListener("input", update);
        textarea.addEventListener("scroll", () => {
            numbers.style.transform = `translateY(${-textarea.scrollTop}px)`;
        }, { passive: true });
        const editor = { wrapper, gutter, numbers, update };
        editors.set(textarea, editor);
        update();
        return wrapper;
    }
    function getContainer(textarea) {
        return editors.get(textarea)?.wrapper ?? textarea.closest(".line-editor") ?? textarea;
    }
    function refresh(textarea) {
        editors.get(textarea)?.update();
    }
    window.LineEditor = { attach, getContainer, refresh };
})();