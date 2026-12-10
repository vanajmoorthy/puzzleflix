// Write routes must act as the user in the verified Authorization header,
// never as a user id or token supplied in the request body.
// The mysql pool is faked and records every query, so we can check whose id
// reaches the database.
process.env.ACCESS_TOKEN_SECRET = "test-access-secret";
process.env.REFRESH_TOKEN_SECRET = "test-refresh-secret";

const jwt = require("jsonwebtoken");
const http = require("http");

const ALICE = "u-alice"; // victim
const BOB = "u-bob"; // attacker (a normal logged-in user)
const MOD = "u-mod"; // moderator, accountelevation 2

const ELEVATION = { [ALICE]: 0, [BOB]: 0, [MOD]: 2 };
const COMMENT_OWNER = { "c-alice": ALICE };
const PUZZLE_AUTHOR = { "p-alice": ALICE };

const mockQueries = [];
const mockQuery = jest.fn((sql, values, cb) => {
    if (typeof values === "function") [cb, values] = [values, undefined];
    const vals = values === undefined ? [] : [].concat(values);
    mockQueries.push({ sql, values: vals });
    if (typeof cb !== "function") return;
    if (/SELECT userid FROM comments WHERE commentid/i.test(sql)) {
        const owner = COMMENT_OWNER[vals[0]];
        return cb(null, owner ? [{ userid: owner }] : []);
    }
    if (/SELECT author FROM puzzles WHERE puzzleid/i.test(sql)) {
        const author = PUZZLE_AUTHOR[vals[0]];
        return cb(null, author ? [{ author }] : []);
    }
    if (/SELECT accountelevation FROM users/i.test(sql)) {
        return cb(null, vals[0] in ELEVATION ? [{ accountelevation: ELEVATION[vals[0]] }] : []);
    }
    if (/SELECT xp FROM users/i.test(sql)) return cb(null, [{ xp: 10 }]);
    if (/FROM puzzles INNER JOIN users/i.test(sql)) {
        return cb(null, [{ puzzleid: vals[0], puzzlename: "p", puzzledata: "[[1]]", author: ALICE, username: "alice" }]);
    }
    if (/^\s*SELECT/i.test(sql)) return cb(null, []);
    return cb(null, { affectedRows: 1 });
});
jest.mock("../queries.js", () => ({ query: (...args) => mockQuery(...args) }));

const app = require("../app.js");
const db = require("../database.js");

let server;
let base;
beforeAll((done) => {
    for (const m of ["log", "table", "error"]) jest.spyOn(console, m).mockImplementation(() => {});
    server = http.createServer(app).listen(0, () => {
        base = `http://127.0.0.1:${server.address().port}`;
        done();
    });
});
afterAll((done) => {
    jest.restoreAllMocks();
    server.close(done);
});
beforeEach(() => {
    mockQueries.length = 0;
});

const sign = (userid, secret = process.env.ACCESS_TOKEN_SECRET) =>
    jwt.sign({ userid, username: userid, email: `${userid}@example.com` }, secret);
// An unsigned ("alg: none") token claiming to be Alice, like the old parseJwt accepted
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const FORGED_ALICE = `${b64({ alg: "none", typ: "JWT" })}.${b64({ userid: ALICE })}.`;
const WRONG_SECRET_ALICE = sign(ALICE, "not-the-real-secret");

const post = async (path, body, token) => {
    const res = await fetch(base + path, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(3000),
    }).catch(() => null);
    if (!res) return { status: "TIMEOUT", json: null };
    const text = await res.text();
    let json;
    try {
        json = JSON.parse(text);
    } catch {
        json = text;
    }
    return { status: res.status, json };
};
const settle = () => new Promise((r) => setTimeout(r, 50));
const idsSentToDb = () => mockQueries.flatMap((q) => q.values);

// Each write route with a body that tries to act as Alice
const PUZZLE = { puzzleid: "p-other", puzzledata: [[1, 2, 3], [4, 5, 6], [7, 0, 8]], progress: "[[1]]" };
const WRITE_ROUTES = [
    ["/api/savepuzzleprogress", { puzzle: PUZZLE }],
    ["/api/addPuzzle", { puzzlename: "x", puzzledata: PUZZLE.puzzledata, solution: [[1, 2, 3], [4, 5, 6], [7, 8, 0]], puzzletype: "eights" }],
    ["/api/addRating", { puzzleid: "p-other", userrating: 5, puzzle: PUZZLE }],
    ["/api/addComment", { puzzleid: "p-other", comment: "hi" }],
    ["/api/submitPuzzle", { puzzleid: "p-other", hasSolvedBefore: true }],
    ["/api/solvedBefore", { puzzleid: "p-other" }],
    ["/api/puzzleprogress", { puzzleid: "p-other" }],
    ["/api/updateBio", { bio: "hacked" }],
    ["/api/changePfp", { url: "/uploads/x.jpg" }],
    ["/api/getElevation", {}],
    ["/api/getLevel", {}],
];
const AUTH_ONLY_ROUTES = [...WRITE_ROUTES, ["/api/removeComment", { commentid: "c-alice" }], ["/api/deletePuzzle", { puzzleid: "p-alice" }], ["/api/upload", {}]];

describe("routes act as the verified header user, not the body", () => {
    test.each(WRITE_ROUTES)("%s ignores a forged body token and body userid", async (path, body) => {
        await post(path, { ...body, accessToken: FORGED_ALICE, userid: ALICE }, sign(BOB));
        await settle();
        const ids = idsSentToDb();
        expect(ids).not.toContain(ALICE);
        expect(ids).toContain(BOB);
    });
});

describe("missing or invalid tokens are rejected", () => {
    test.each(AUTH_ONLY_ROUTES)("%s without a header token is 401", async (path, body) => {
        const res = await post(path, { ...body, accessToken: sign(ALICE), userid: ALICE });
        expect(res.status).toBe(401);
        expect(mockQueries).toHaveLength(0);
    });

    test.each([
        ["unsigned token", FORGED_ALICE],
        ["token signed with another secret", WRONG_SECRET_ALICE],
    ])("a header %s is 403", async (_name, token) => {
        const res = await post("/api/addComment", { puzzleid: "p1", comment: "x" }, token);
        expect(res.status).toBe(403);
        expect(mockQueries).toHaveLength(0);
    });

    test.each(["progresspuzzles", "solveagain", "yourpuzzles"])(
        "personal list %s needs a header token, a body token is not enough",
        async (type) => {
            const res = await post("/api/paginatedpuzzle", { type, accessToken: sign(ALICE), index: 0, count: 10, mode: "orderByName" });
            expect(res.status).toBe(401);
            expect(idsSentToDb()).not.toContain(ALICE);
        }
    );

    test("personal list uses the header user", async () => {
        await post("/api/paginatedpuzzle", { type: "yourpuzzles", accessToken: FORGED_ALICE, index: 0, count: 10, mode: "orderByName" }, sign(BOB));
        await settle();
        expect(idsSentToDb()).toContain(BOB);
        expect(idsSentToDb()).not.toContain(ALICE);
    });

    test("public puzzle list still works without a token", async () => {
        const res = await post("/api/paginatedpuzzle", { type: "puzzles", index: 0, count: 10, mode: "orderByName", puzzletype: "sudoku" });
        expect(res.status).not.toBe(401);
    });
});

describe("owner checks", () => {
    const deletes = (table) => mockQueries.filter((q) => new RegExp(`DELETE FROM ${table}`, "i").test(q.sql));

    test("cannot remove someone else's comment", async () => {
        const res = await post("/api/removeComment", { commentid: "c-alice", accessToken: FORGED_ALICE }, sign(BOB));
        expect(res.status).toBe(403);
        expect(deletes("comments")).toHaveLength(0);
    });

    test("can remove your own comment", async () => {
        const res = await post("/api/removeComment", { commentid: "c-alice" }, sign(ALICE));
        expect(res.status).toBe(200);
        expect(deletes("comments")).toHaveLength(1);
    });

    test("a moderator can remove any comment", async () => {
        const res = await post("/api/removeComment", { commentid: "c-alice" }, sign(MOD));
        expect(res.status).toBe(200);
    });

    test("removing a missing comment is 404", async () => {
        const res = await post("/api/removeComment", { commentid: "nope" }, sign(ALICE));
        expect(res.status).toBe(404);
    });

    test("cannot delete someone else's puzzle", async () => {
        const res = await post("/api/deletePuzzle", { puzzleid: "p-alice", accessToken: FORGED_ALICE }, sign(BOB));
        expect(res.status).toBe(403);
        expect(deletes("puzzles")).toHaveLength(0);
        expect(deletes("comments")).toHaveLength(0);
    });

    test("can delete your own puzzle", async () => {
        const res = await post("/api/deletePuzzle", { puzzleid: "p-alice" }, sign(ALICE));
        expect(res.status).toBe(200);
        expect(deletes("puzzles")).toHaveLength(1);
    });

    test("a moderator can delete any puzzle", async () => {
        const res = await post("/api/deletePuzzle", { puzzleid: "p-alice" }, sign(MOD));
        expect(res.status).toBe(200);
    });

    test("deleting a missing puzzle is 404", async () => {
        const res = await post("/api/deletePuzzle", { puzzleid: "nope" }, sign(MOD));
        expect(res.status).toBe(404);
    });

    test("changePfp only ever updates your own avatar", async () => {
        await post("/api/changePfp", { url: "/uploads/x.jpg", userid: ALICE }, sign(BOB));
        const update = mockQueries.find((q) => /UPDATE users SET avatar/i.test(q.sql));
        expect(update.values).toEqual(["/uploads/x.jpg", BOB]);
    });

    test("updateBio updates your own bio", async () => {
        const res = await post("/api/updateBio", { bio: "hello" }, sign(BOB));
        expect(res.status).toBe(200);
        const update = mockQueries.find((q) => /UPDATE users SET bio/i.test(q.sql));
        expect(update.values).toEqual(["hello", BOB]);
    });
});

describe("user search input is matched literally", () => {
    const searchQuery = () => mockQueries.find((q) => /FROM users WHERE username/i.test(q.sql));

    test("uses LIKE, not REGEXP, with wildcards escaped", async () => {
        await post("/api/searchUsers", { username: "a%_\\(.*" });
        const q = searchQuery();
        expect(q.sql).not.toMatch(/REGEXP/i);
        expect(q.sql).toMatch(/LIKE \? ESCAPE/i);
        expect(q.values).toEqual(["%a\\%\\_\\\\(.*%"]);
    });

    test("caps the search length", async () => {
        await post("/api/searchUsers", { username: "x".repeat(5000) });
        expect(searchQuery().values[0]).toBe("%" + "x".repeat(50) + "%");
    });

    test("non-string or empty input returns no results without a query", async () => {
        for (const username of [{ $regex: ".*" }, ["a"], "", null]) {
            const res = await post("/api/searchUsers", { username });
            expect(res.json).toEqual([]);
        }
        expect(searchQuery()).toBeUndefined();
    });

    test("escapeLike", () => {
        expect(db.escapeLike("50%_off\\")).toBe("50\\%\\_off\\\\");
        expect(db.escapeLike("plain")).toBe("plain");
    });
});
