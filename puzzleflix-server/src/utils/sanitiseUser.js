// Whitelists for user rows that leave the server. Never add `password`.
// Anything not listed here is dropped, so a new column stays private by default.

// Safe for anyone to see (profile pages, search results)
const PUBLIC_USER_FIELDS = [
    "userid",
    "username",
    "fname",
    "sname",
    "accountelevation",
    "groupcreated",
    "avatar",
    "bio",
    "xp",
    "datecreated",
];

// Only for the logged-in user looking at their own account
const SELF_USER_FIELDS = [...PUBLIC_USER_FIELDS, "email", "lastloggedin", "online", "private"];

// The search dropdown only shows a name and avatar
const SEARCH_USER_FIELDS = ["userid", "username", "avatar"];

const pick = (row, fields) => {
    if (row == null || typeof row !== "object") return row;
    const out = {};
    for (const field of fields) {
        if (Object.prototype.hasOwnProperty.call(row, field)) out[field] = row[field];
    }
    return out;
};

const publicUser = (row) => pick(row, PUBLIC_USER_FIELDS);
const selfUser = (row) => pick(row, SELF_USER_FIELDS);
const searchUser = (row) => pick(row, SEARCH_USER_FIELDS);

// Self view only when the verified token belongs to the same user as the row
const userForViewer = (row, viewerUserid) =>
    row && viewerUserid != null && row.userid === viewerUserid ? selfUser(row) : publicUser(row);

module.exports = {
    PUBLIC_USER_FIELDS,
    SELF_USER_FIELDS,
    SEARCH_USER_FIELDS,
    publicUser,
    selfUser,
    searchUser,
    userForViewer,
};
