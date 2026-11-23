function run(args) {
    let value = args.trim();

    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
    }

    return value + "\r\n";
}

module.exports = { run };

