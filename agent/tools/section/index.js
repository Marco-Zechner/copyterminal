function run(args, context) {
    const title = String(args?.title ?? args?.name ?? "").trim();
    if (!title) throw new Error("Section requires a title.");

    context.onOutput("", { stream: "ui", event: "section-start", title, sectionId: args.sectionId });
}

module.exports = { run };