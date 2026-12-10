// Checks that no API response leaks password hashes, and that emails only go
// to the user they belong to. The mysql pool is mocked with a tiny fake that
// honours the column list in each SELECT, so the real SQL and routes are tested.
process.env.ACCESS_TOKEN_SECRET = "test-access-secret";
process.env.REFRESH_TOKEN_SECRET = "test-refresh-secret";

const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const http = require("http");

const PASSWORD = "correct horse";
const ALICE = {
    userid: "u-alice",
    username: "alice",
    fname: "Alice",
    sname: "Smith",
    email: "alice@example.com",
    password: bcrypt.hashSync(PASSWORD, 4),
    accountelevation: 0,
    groupcreated: 15,
    avatar: "/uploads/alice.jpg",
    lastloggedin: "2026-01-01 10:00:00",
    online: 0,
    datecreated: "2025-01-01 10:00:00",
    bio: "hi",
    xp: 120,
    private: 0,
};
const BOB = { ...ALICE, userid: "u-bob", username: "bob", email: "bob@example.com", fname: "Bob" };
const USERS = [ALICE, BOB];
const COMMENT = { commentid: "c1", userid: "u-bob", puzzleid: "p1", dateposted: "2026-01-02", commentdata: "nice" };

// Fake mysql: returns user rows projected onto the selected columns
const project = (row, columns) => {
    if (columns.includes("*")) return { ...row };
    const out = {};
    for (const c of columns) {
        const name = c.replace(/^users\./, "");
        if (name in row) out[name] = row[name];
    }
    return out;
};
const mockQuery = jest.fn((sql, values, cb) => {
    if (typeof values === "function") [cb, values] = [values, undefined];
    if (typeof cb !== "function") return;
    const vals = values === undefined ? [] : [].concat(values);
    const userSelect = sql.match(/^\s*SELECT (.+?) FROM users(?:\s|$)/i);
    if (userSelect) {
        const columns = userSelect[1].split(",").map((c) => c.trim());
        let rows = USERS;
        if (/username LIKE/i.test(sql)) {
            const needle = vals[0].replace(/^%|%$/g, "").replace(/\\(.)/g, "$1");
            rows = USERS.filter((u) => u.username.includes(needle));
        }
        else if (/WHERE username = \?/i.test(sql)) rows = USERS.filter((u) => u.username === vals[0]);
        else if (/WHERE userid = \?/i.test(sql)) rows = USERS.filter((u) => u.userid === vals[0]);
        return cb(null, rows.map((r) => project(r, columns)));
    }
    if (/FROM comments, users/i.test(sql)) {
        const m = sql.match(/^\s*SELECT (.+?) FROM comments/i);
        const columns = m[1].split(",").map((c) => c.trim());
        const row = {};
        for (const c of columns) {
            if (c === "comments.*") Object.assign(row, COMMENT);
            else Object.assign(row, project(BOB, [c]));
        }
        return cb(null, [row]);
    }
    return cb(null, []);
});
jest.mock("../queries.js", () => ({ query: (...args) => mockQuery(...args) }));

const app = require("../app.js");
const sanitise = require("../utils/sanitiseUser.js");

let server;
let base;
beforeAll((done) => {
    jest.spyOn(console, "log").mockImplementation(() => {});
    jest.spyOn(console, "table").mockImplementation(() => {});
    server = http.createServer(app).listen(0, () => {
        base = `http://127.0.0.1:${server.address().port}`;
        done();
    });
});
afterAll((done) => {
    jest.restoreAllMocks();
    server.close(done);
});

const tokenFor = (user) => jwt.sign({ userid: user.userid, username: user.username, email: user.email }, process.env.ACCESS_TOKEN_SECRET);
const post = async (path, body, token) => {
    const res = await fetch(base + path, {
        method: "POST",
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
    });
    const text = await res.text();
    let json;
    try {
        json = JSON.parse(text);
    } catch {
        json = text;
    }
    return { status: res.status, text, json };
};

const expectNoSecrets = (text) => {
    expect(text).not.toMatch(/"password"/);
    expect(text).not.toContain(ALICE.password);
    expect(text).not.toContain(BOB.password);
};

describe("sanitiseUser helpers", () => {
    test("never include password", () => {
        for (const fn of [sanitise.publicUser, sanitise.selfUser, sanitise.searchUser]) {
            expect(fn(ALICE)).not.toHaveProperty("password");
        }
        expect(sanitise.SELF_USER_FIELDS).not.toContain("password");
    });

    test("email only in the self view", () => {
        expect(sanitise.publicUser(ALICE)).not.toHaveProperty("email");
        expect(sanitise.searchUser(ALICE)).not.toHaveProperty("email");
        expect(sanitise.selfUser(ALICE).email).toBe(ALICE.email);
        expect(sanitise.userForViewer(ALICE, "u-alice").email).toBe(ALICE.email);
        expect(sanitise.userForViewer(ALICE, "u-bob")).not.toHaveProperty("email");
        expect(sanitise.userForViewer(ALICE, undefined)).not.toHaveProperty("email");
    });
});

describe("POST /api/searchUsers (no auth)", () => {
    test("returns only id, username and avatar", async () => {
        const res = await post("/api/searchUsers", { username: "a" });
        expect(res.status).toBe(200);
        expectNoSecrets(res.text);
        expect(res.text).not.toContain("@example.com");
        expect(res.json.length).toBeGreaterThan(0);
        for (const u of res.json) expect(Object.keys(u).sort()).toEqual(["avatar", "userid", "username"]);
    });

    test("the SQL never selects password or *", () => {
        const sqls = mockQuery.mock.calls.map((c) => c[0]).filter((q) => /FROM users WHERE username LIKE/.test(q));
        expect(sqls.length).toBeGreaterThan(0);
        for (const q of sqls) {
            expect(q).not.toMatch(/\*/);
            expect(q).not.toMatch(/password|email/i);
        }
    });
});

describe("POST /api/userdata", () => {
    test("another user's profile has no password and no email", async () => {
        const res = await post("/api/userdata", { username: "alice" }, tokenFor(BOB));
        expect(res.status).toBe(200);
        expectNoSecrets(res.text);
        expect(res.json).not.toHaveProperty("email");
        // fields the profile page reads are still there
        for (const f of ["userid", "username", "fname", "sname", "xp", "groupcreated", "accountelevation", "avatar"]) {
            expect(res.json).toHaveProperty(f, ALICE[f]);
        }
    });

    test("your own profile includes your email but not your password", async () => {
        const res = await post("/api/userdata", { username: "alice" }, tokenFor(ALICE));
        expect(res.status).toBe(200);
        expectNoSecrets(res.text);
        expect(res.json.email).toBe(ALICE.email);
    });

    test("an accessToken in the body cannot claim to be someone else", async () => {
        const forged = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64") + "." +
            Buffer.from(JSON.stringify({ userid: "u-alice" })).toString("base64") + ".";
        const res = await post("/api/userdata", { username: "alice", accessToken: forged }, tokenFor(BOB));
        expect(res.json).not.toHaveProperty("email");
    });

    test("still requires a token", async () => {
        const res = await post("/api/userdata", { username: "alice" });
        expect(res.status).toBe(401);
    });
});

describe("POST /api/login", () => {
    test("returns the user's own details without the password hash", async () => {
        const res = await post("/api/login", { username: "alice", password: PASSWORD });
        expect(res.status).toBe(200);
        expectNoSecrets(res.text);
        expect(res.json.user.email).toBe(ALICE.email);
        // fields App.setLocalStorageUser reads
        for (const f of ["username", "fname", "sname", "accountelevation", "groupcreated", "email", "userid", "xp", "avatar"]) {
            expect(res.json.user).toHaveProperty(f, ALICE[f]);
        }
    });

    test("wrong password is rejected", async () => {
        const res = await post("/api/login", { username: "alice", password: "nope" });
        expect(res.status).toBe(500);
        expectNoSecrets(res.text);
    });

    test("unknown username is rejected without crashing", async () => {
        const res = await post("/api/login", { username: "nobody", password: "x" });
        expect(res.status).toBe(500);
        expect(res.text).toBe("Username is not registered!");
    });
});

describe("POST /api/getcomments", () => {
    test("comments carry the author's username and avatar only", async () => {
        const res = await post("/api/getcomments", { puzzleid: "p1" }, tokenFor(ALICE));
        expect(res.status).toBe(200);
        expectNoSecrets(res.text);
        expect(res.text).not.toContain("@example.com");
        expect(res.json[0]).toMatchObject({ username: "bob", avatar: BOB.avatar, commentdata: "nice" });
    });
});
