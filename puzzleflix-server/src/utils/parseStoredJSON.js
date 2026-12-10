// Puzzle data is stored as JSON text (written with JSON.stringify). This
// replaces the old eval() calls: JSON.parse only accepts data, so a stored
// string such as "process.exit(1)" is rejected instead of executed.
// Non-string values (already-parsed arrays, numbers, null) pass through.
// maxDepth is how many layers of JSON encoding to unwrap.
const parseStoredJSON = (value, maxDepth = 1) => {
    let data = value;
    for (let i = 0; i < maxDepth && typeof data === "string"; i++) {
        data = JSON.parse(data);
    }
    return data;
};

// Same as parseStoredJSON, but returns null instead of throwing on bad input.
const safeParseStoredJSON = (value, maxDepth = 1) => {
    try {
        return parseStoredJSON(value, maxDepth);
    } catch (err) {
        console.error("Could not parse stored puzzle data:", err.message);
        return null;
    }
};

module.exports = { parseStoredJSON, safeParseStoredJSON };
