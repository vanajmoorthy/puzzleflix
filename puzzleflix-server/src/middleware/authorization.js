const jwt = require("jsonwebtoken");
require('dotenv').config();

// Reads and verifies the Bearer token from the Authorization header.
// Returns { user } on success, { error, status } otherwise.
const verifyRequestToken = (req) => {
    const authHeader = req.headers['authorization']; //Bearer TOKEN
    const token = authHeader && authHeader.split(" ")[1]; //Bearer index 0, TOKEN index 1

    if (token == null) {
        return { status: 401, error: "NULL TOKEN" };
    }
    try {
        //verify token was created using our secret
        const user = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET);
        if (!user || typeof user.userid !== "string" || user.userid === "") {
            return { status: 403, error: "Invalid token" };
        }
        return { user };
    } catch (error) {
        return { status: 403, error: error.message };
    }
}

// Middleware: the verified token payload is available as req.user.
// Routes must take the user's identity from req.user, never from the request body.
const authenticateToken = (req, res, next) => {
    const result = verifyRequestToken(req);
    if (result.error) {
        return res.status(result.status).json({ error: result.error });
    }
    req.user = result.user;
    next();
}

module.exports = { authenticateToken, verifyRequestToken };
