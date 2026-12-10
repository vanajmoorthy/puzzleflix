// Puzzle boards travel as JSON: either an array, a JSON string of an array,
// or (for saved progress) a JSON string of that JSON string. This replaces the
// old eval() calls, which would run any script stored in a puzzle.
// maxDepth is how many layers of JSON encoding to unwrap.
export const parsePuzzleData = (value, maxDepth = 1) => {
    let data = value;
    for (let i = 0; i < maxDepth && typeof data === "string"; i++) {
        data = JSON.parse(data);
    }
    return data;
};
