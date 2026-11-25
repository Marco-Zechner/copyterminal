(() => {
    const defaults = Object.freeze({
        shareInputFragments: false,
        shareOutputFragments: false,
        focusDimming: 22,
        focusGrayscale: 0,
        replaceSameSyntax: 100,
        replaceDiffSyntax: "white",
        replaceDiffHighlight: "diff",
        replaceDiffWhitespace: "dotted",
        replaceDiffContrast: 50
    });

    const validators = Object.freeze({
        shareInputFragments: value => typeof value === "boolean",
        shareOutputFragments: value => typeof value === "boolean",
        focusDimming: value => Number.isInteger(value) && value >= 0 && value <= 80,
        focusGrayscale: value => Number.isInteger(value) && value >= 0 && value <= 100,
        replaceSameSyntax: value => Number.isInteger(value) && value >= 0 && value <= 200,
        replaceDiffSyntax: value => ["white", "diff", "syntax"].includes(value),
        replaceDiffHighlight: value => ["diff", "underline", "none"].includes(value),
        replaceDiffWhitespace: value => ["full", "dotted", "hidden"].includes(value),
        replaceDiffContrast: value => Number.isInteger(value) && value >= 0 && value <= 100
    });

    function validatePatch(values) {
        if (!values || typeof values !== "object" || Array.isArray(values)) {
            throw new TypeError("Menu settings must be an object.");
        }

        const result = {};

        for (const [key, value] of Object.entries(values)) {
            if (!Object.hasOwn(validators, key) || !validators[key](value)) {
                throw new Error(`Invalid Menu setting: ${key}`);
            }

            result[key] = value;
        }

        return result;
    }

    function normalize(values) {
        return { ...defaults, ...validatePatch(values) };
    }

    function snapToAnchor(value, maximum) {
        const interval = maximum / 2;
        return Math.max(0, Math.min(maximum, Math.round(value / interval) * interval));
    }

    const api = { defaults, validatePatch, normalize, snapToAnchor };

    if (typeof module !== "undefined" && module.exports) module.exports = api;
    else window.MenuSettings = api;
})();