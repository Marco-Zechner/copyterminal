const { success, failure } = require("../tool-result");

function run(args, context) {
    const title = String(args?.title ?? args?.name ?? "").trim();

    if (!title) return failure("Section requires a title.");

    context.onOutput("", { stream: "ui", event: "section-start", title, sectionId: args.sectionId });

    return success();
}

module.exports = { run };