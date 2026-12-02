const { parse } = require("./parser");
const { extractHotfix } = require("../parser");
const { createWorkerController } = require("./worker-controller");

const controller = createWorkerController();

module.exports = Object.freeze({
    parse,
    extract: extractHotfix,
    start: controller.start,
    stop: controller.stop,
    isActive: controller.isActive
});