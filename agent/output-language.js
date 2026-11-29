function getOutputLanguage(module) {
    if (!module) return null;

    if (module.type === "read") {
        if (typeof module.args?.path !== "string") return null;

        const name = module.args.path.split(/[\\/]/).at(-1);
        const extension = name.match(/\.([a-z0-9+#-]{1,16})$/i)?.[1];

        return extension ? `file:${extension.toLowerCase()}` : null;
    }

    if (module.type !== "git" || typeof module.value !== "string") {
        return null;
    }

    const command = module.value.trim();

    // Git invocations are ultimately executed through PowerShell.
    // Recognize only simple, explicitly supported command forms.
    // Compound commands and unfamiliar options remain ordinary output.
    const status = /^status(?:[ \t]+(?:-s|-b|-sb|-bs|--short|--branch|--porcelain(?:=v1)?|--untracked-files(?:=(?:no|normal|all))?))*$/;

    const diff = /^diff(?:[ \t]+(?:--cached|--staged|--no-color|--color(?:=(?:always|never|auto))?))*(?:[ \t]+--(?:[ \t]+[a-zA-Z0-9_./\\-]+)*)?$/;

    if (status.test(command)) return "git-status";
    if (diff.test(command)) return "git-diff";

    return null;
}

module.exports = { getOutputLanguage };