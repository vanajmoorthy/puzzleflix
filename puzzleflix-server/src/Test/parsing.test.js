// Tests for the code paths that used to eval() stored puzzle data.
// The mysql pool is mocked so these run without a database.
jest.mock("../queries.js", () => ({ query: jest.fn() }));

const { parseStoredJSON, safeParseStoredJSON } = require("../utils/parseStoredJSON.js");
const db = require("../database.js");
const sudoku = require("../GameFunctions/sudoku.js");

const PUZZLE = [
    [0, 0, 0, 0, 0, 5, 9, 0, 8],
    [0, 8, 7, 1, 0, 0, 0, 4, 0],
    [6, 0, 4, 7, 0, 8, 0, 0, 0],
    [7, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 5, 0, 0, 1, 0, 0],
    [0, 0, 0, 0, 4, 0, 0, 0, 0],
    [2, 0, 0, 0, 5, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 2, 0, 1],
    [0, 0, 6, 0, 2, 0, 0, 3, 0],
];
const SOLUTION = [
    [1, 2, 3, 4, 6, 5, 9, 7, 8],
    [5, 8, 7, 1, 9, 2, 3, 4, 6],
    [6, 9, 4, 7, 3, 8, 5, 1, 2],
    [7, 3, 2, 6, 1, 9, 4, 8, 5],
    [4, 6, 9, 5, 8, 3, 1, 2, 7],
    [8, 1, 5, 2, 4, 7, 6, 9, 3],
    [2, 7, 1, 3, 5, 4, 8, 6, 9],
    [3, 4, 8, 9, 7, 6, 2, 5, 1],
    [9, 5, 6, 8, 2, 1, 7, 3, 4],
];

const MALICIOUS = [
    "process.exit(1)",
    "require('child_process').execSync('true')",
    "(() => { globalThis.__pwned = true; return [[1]]; })()",
    "[[1,2,3]].concat(globalThis.__pwned = true)",
];

beforeEach(() => {
    delete globalThis.__pwned;
    jest.spyOn(console, "error").mockImplementation(() => {});
    // If anything evaluates a payload, fail the test instead of killing jest
    jest.spyOn(process, "exit").mockImplementation(() => {
        throw new Error("process.exit was called");
    });
});

afterEach(() => {
    jest.restoreAllMocks();
});

afterAll(() => {
    expect(globalThis.__pwned).toBeUndefined();
});

describe("parseStoredJSON", () => {
    test("parses a JSON board string", () => {
        expect(parseStoredJSON(JSON.stringify(PUZZLE))).toEqual(PUZZLE);
    });

    test("passes through values that are already parsed", () => {
        expect(parseStoredJSON(PUZZLE)).toBe(PUZZLE);
        expect(parseStoredJSON(4.5)).toBe(4.5);
        expect(parseStoredJSON(null)).toBeNull();
    });

    test("unwraps double-encoded progress when asked", () => {
        const twice = JSON.stringify(JSON.stringify(PUZZLE));
        expect(parseStoredJSON(twice)).toEqual(JSON.stringify(PUZZLE));
        expect(parseStoredJSON(twice, 2)).toEqual(PUZZLE);
    });

    test.each(MALICIOUS)("rejects code instead of running it: %s", (payload) => {
        expect(() => parseStoredJSON(payload)).toThrow(SyntaxError);
        expect(safeParseStoredJSON(payload)).toBeNull();
        expect(process.exit).not.toHaveBeenCalled();
        expect(globalThis.__pwned).toBeUndefined();
    });

    test("a JSON-encoded code string comes back as inert text", () => {
        expect(parseStoredJSON(JSON.stringify("process.exit(1)"))).toBe("process.exit(1)");
    });
});

describe("db.formatPuzzleJSON", () => {
    test("turns stored puzzledata text into arrays", (done) => {
        const rows = [
            { puzzleid: "a", puzzledata: JSON.stringify(PUZZLE), solution: JSON.stringify(SOLUTION) },
            { puzzleid: "b", puzzledata: JSON.stringify(SOLUTION) },
        ];
        db.formatPuzzleJSON(rows, (result) => {
            expect(result[0].puzzledata).toEqual(PUZZLE);
            expect(result[1].puzzledata).toEqual(SOLUTION);
            // solution is left as stored text, as before
            expect(result[0].solution).toBe(JSON.stringify(SOLUTION));
            done();
        });
    });

    test("calls back with undefined for an empty list", (done) => {
        db.formatPuzzleJSON([], (result) => {
            expect(result).toBeUndefined();
            done();
        });
    });

    test.each(MALICIOUS)("does not execute stored code: %s", (payload, done) => {
        db.formatPuzzleJSON([{ puzzleid: "x", puzzledata: payload }], (result) => {
            expect(result[0].puzzledata).toBeNull();
            expect(process.exit).not.toHaveBeenCalled();
            expect(globalThis.__pwned).toBeUndefined();
            done();
        });
    });
});

describe("db.formatFedPuzzleJson", () => {
    test("formats stored boards as string grids for the federation API", (done) => {
        db.formatFedPuzzleJson([{ puzzleid: "a", author: "u1", puzzledata: JSON.stringify(PUZZLE) }], (result) => {
            expect(result[0].puzzle).toEqual(PUZZLE.map((row) => row.map(String)));
            expect(result[0].sudoku_id).toBe("a");
            expect(result[0].author_id).toBe("u1");
            expect(result[0].group).toBe(15);
            done();
        });
    });

    test.each(MALICIOUS)("skips stored code without running it: %s", (payload, done) => {
        db.formatFedPuzzleJson([{ puzzleid: "x", puzzledata: payload }], (result) => {
            expect(result[0].puzzle).toBeNull();
            expect(globalThis.__pwned).toBeUndefined();
            done();
        });
    });
});

describe("sudoku.checkValidity / checkSolution", () => {
    test("accepts a valid 9x9 board as an array or JSON text", () => {
        expect(sudoku.checkValidity(PUZZLE)).toBe(true);
        expect(sudoku.checkValidity(JSON.stringify(PUZZLE))).toBe(true);
    });

    test("rejects boards of the wrong shape", () => {
        expect(sudoku.checkValidity([[1, 2, 3]])).toBe(false);
        expect(sudoku.checkValidity("[[1,2,3]]")).toBe(false);
    });

    test("recognises a correct solution", (done) => {
        sudoku.checkSolution(JSON.stringify(SOLUTION), (valid) => {
            expect(valid).toBe(true);
            done();
        });
    });

    test("recognises an incorrect solution", (done) => {
        const wrong = SOLUTION.map((row) => row.slice());
        wrong[0][0] = 2;
        sudoku.checkSolution(wrong, (valid) => {
            expect(valid).toBe(false);
            done();
        });
    });

    test.each(MALICIOUS)("rejects code instead of running it: %s", (payload, done) => {
        expect(sudoku.checkValidity(payload)).toBe(false);
        sudoku.checkSolution(payload, (valid) => {
            expect(valid).toBe(false);
            expect(globalThis.__pwned).toBeUndefined();
            done();
        });
    });
});
