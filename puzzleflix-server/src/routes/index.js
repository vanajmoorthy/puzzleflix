var express = require("express");
var router = express.Router();
const cors = require("cors");
const bodyParser = require("body-parser");
const { v1: uuidv1 } = require("uuid");
const bcrypt = require("bcrypt");

const multer = require("multer");
const path = require("path");

const sharp = require("sharp");
const fs = require("fs");

//custom functions
const db = require("./../database");
const pool = require("../queries.js");
const jwtTokens = require("./../middleware/token");
const authorization = require("./../middleware/authorization");
const sudokusolver = require("./../GameFunctions/sudokusolver");
const { selfUser, searchUser, userForViewer } = require("./../utils/sanitiseUser");

const { origins, axiosConfig } = require("./config");

require("dotenv").config();

const environment = process.env.APP_ENVIRONMENT;

//------------------------Middleware-------------------------
// Middleware

// console.log(origins);

router.use(bodyParser.json());
router.use(bodyParser.urlencoded({ extended: true }));

if (environment == "LOCAL") {
    const corsOptions = {
        origin: function (origin, callback) {
            if (['http://127.0.2.2:24600', 'http://localhost:3000'].includes(origin) || !origin) {
                callback(null, true);
            } else {
                callback(new Error('Not allowed by CORS'));
            }
        },
        credentials: true
    };
    router.use(cors(corsOptions));

    // router.use(
    //     cors({
    //         origin: origins, // <-- location of the react app were connecting to
    //         credentials: true,
    //     })
    // );
} else if (environment == "PRODUCTION") {
    router.use(cors());
} else {
    console.log("Incorrect environemnt: Options are LOCAL and PRODUCTION");
}

//-----------------------------------------------------------

// User identity always comes from the verified Authorization header token
// (req.user, set by authorization.authenticateToken). Never trust a user id
// or token sent in the request body.

// Elevation 2 = moderator: may remove any comment or puzzle (matches the client UI)
const MODERATOR_ELEVATION = 2;

// callback(err, true/false): is the verified user the owner, or a moderator?
const canModify = (userid, ownerUserid, callback) => {
    if (ownerUserid != null && ownerUserid === userid) return callback(null, true);
    db.getElevation([userid], (row) => {
        callback(null, !!row && Number(row.accountelevation) >= MODERATOR_ELEVATION);
    });
};

const MAX_SEARCH_LENGTH = 50;

router.get("/test", async (req, res) => {
    res.send({ "everyhing": "working fine" });
});

router.get('/api/test', (req, res) => {
    res.json({ message: "API test route working" });
});


router.post("/signup", async (req, res) => {
    try {
        db.checkUsernameEmail(
            [req.body.username, req.body.email],
            async (err, result) => {
                if (err) {
                    return res.status(500).send("Error Check Details!");
                }
                if (result[0] != null) {
                    return res.status(500).send("Username or email already taken!");
                }
                const hashedPassword = await bcrypt.hash(
                    req.body.password,
                    16
                );
                let id = uuidv1();
                let values = [
                    id, // UserID
                    req.body.username,
                    req.body.firstname,
                    req.body.surname,
                    req.body.email,
                    hashedPassword,
                    0, // Elevation (default 0)
                    15, // Group
                    "/uploads/1679312777040-defaultPfp.png.jpg", // PFP
                    "", // Will be overwritten in function (date)
                    1, // Online
                    "", // Will be overwritten in function (date)
                    "", // Bio
                    0, //xp
                    1, // Private
                ];
                db.addNewUser(values, async (error, result) => {
                    if (error) {
                        console.error("signup addNewUser failed:", error.code || error.message);
                        return res.status(500).send("Error Check Details!");
                    }
                    let tokens = jwtTokens.jwtTokens(id, req.body.username, req.body.email);

                    if (result && result.length > 0) {
                        delete result[0].password;
                        tokens.user = result[0];
                    } else {
                        tokens.user = { id: id, username: req.body.username, email: req.body.email };
                    }

                    res.cookie("refresh_token", tokens.refreshToken, { httpOnly: true });
                    res.json(tokens);
                });
            }
        );
    } catch (err) {
        console.error("signup failed:", err.message);
        res.status(500).send("FAILURE");
    }
});

router.post("/login", async (req, res) => {
    try {
        const { username, password } = req.body;

        db.getUsers([username], async (err, result) => {
            result = JSON.parse(JSON.stringify(result));

            if (err) {
                res.status(500).send(
                    "Incorrect Credentials! Please check fields!"
                );
            } else {
                if (!result || result.length == 0) {
                    res.status(500).send("Username is not registered!");
                } else {
                    const validPassword = await bcrypt.compare(
                        password,
                        result[0].password
                    );
                    if (!validPassword)
                        res.status(500).send("Incorrect Password!");
                    else {
                        let tokens = jwtTokens.jwtTokens(
                            result[0].userid,
                            result[0].username,
                            result[0].email
                        );
                        res.cookie("refresh_token", tokens.refreshToken, {
                            httpOnly: true,
                        });
                        // Only the user's own safe fields: never the password hash
                        tokens.user = selfUser(result[0]);

                        // Log in
                        db.userLoginTime(username);
                        res.json(tokens); //send back access token and refresh token
                    }
                }
            }
        });
    } catch (err) {
        res.status(500).send(new Error("Failure"));
    }
});

// update the bio for the user
router.post("/updateBio", authorization.authenticateToken, (req, res) => {
    try {
        const bioText = typeof req.body.bio === "string" ? req.body.bio.slice(0, 200) : "";
        db.updateBio([req.user.userid, bioText], (ok) => {
            if (ok == false) {
                res.status(500).send("bio is not updated");
            } else {
                res.status(200).json("Success");
            }
        });
    } catch (err) {
        res.status(500).send(new Error("Failure"));
    }
});
// For retrieving user data from database
router.post("/userdata", authorization.authenticateToken, (req, res) => {
    try {
        let username = req.body.username;

        db.getUsers([username], async (err, result) => {
            result = JSON.parse(JSON.stringify(result));

            if (err) {
                res.status(500).send(
                    "Incorrect Credentials! Please check fields!"
                );
            } else {
                // Email and other private fields only for the user's own profile
                res.json(userForViewer(result[0], req.user && req.user.userid));
            }
        });
    } catch (err) {
        res.status(500).send(new Error("Failure"));
    }
});

// For retrieving user data for search bar
router.post("/searchUsers", (req, res) => {
    try {
        const { username } = req.body;
        if (typeof username !== "string" || username.length === 0) {
            return res.json([]);
        }

        db.getUsersMatching([username.slice(0, MAX_SEARCH_LENGTH)], async (err, result) => {
            result = JSON.parse(JSON.stringify(result));

            // console.log(result);
            if (err || !Array.isArray(result)) {
                result = [];
            }
            res.json(result.map(searchUser));
        });
    } catch (err) {
        res.status(200).send([]);
    }
});

// Get paginated and sorted puzzles for content belt
router.post("/paginatedpuzzle", (req, res) => {
    // Lists tied to the current user need a verified token
    const personalTypes = ["progresspuzzles", "solveagain", "yourpuzzles"];
    let verifiedUserid = null;
    if (personalTypes.includes(req.body.type)) {
        const auth = authorization.verifyRequestToken(req);
        if (auth.error) {
            return res.status(auth.status).json({ error: auth.error });
        }
        verifiedUserid = auth.user.userid;
    }

    // For retreiving from all puzzles
    if (req.body.type == "puzzles" || req.body.type == "eights") {
        db.getPuzzlesFrom(
            req.body.index,
            req.body.count,
            req.body.mode,
            req.body.puzzletype,
            (callback) => {
                if (callback == null) {
                    res.status(500).send(new Error("FAILURE"));
                } else {
                    db.formatPuzzleJSON(callback[0], (result) => {
                        // console.log(result);
                        res.status(200).json([result, callback[1]]);
                    });
                }
            }
        );
    }
    // For retrieving from puzzles user has progress in
    else if (req.body.type == "progresspuzzles") {
        let userid = verifiedUserid;
        db.getResumablesFrom(
            userid,
            req.body.index,
            req.body.count,
            req.body.mode,
            (callback) => {
                if (callback == null) {
                    res.status(500).send(new Error("FAILURE"));
                } else {
                    db.formatPuzzleJSON(callback[0], (result) => {
                        // console.log(result);
                        res.status(200).json([result, callback[1]]);
                    });
                }
            }
        );
    }
    // For retrieving from puzzles user has already solved
    else if (req.body.type == "solveagain") {
        let userid = verifiedUserid;
        db.getSolvedFrom(
            userid,
            req.body.index,
            req.body.count,
            req.body.mode,
            (callback) => {
                if (callback == null) {
                    res.status(500).send(new Error("FAILURE"));
                } else {
                    db.formatPuzzleJSON(callback[0], (result) => {
                        // console.log(result);
                        res.status(200).json([result, callback[1]]);
                    });
                }
            }
        );
    }
    // For retreiving from puzzles the user has created
    else if (req.body.type == "yourpuzzles") {
        let userid = verifiedUserid;
        db.puzzlesByUserFrom(
            userid,
            req.body.index,
            req.body.count,
            req.body.mode,
            (callback) => {
                if (callback == null) {
                    res.status(500).send(new Error("FAILURE"));
                } else {
                    db.formatPuzzleJSON(callback[0], (result) => {
                        // console.log(result);
                        res.status(200).json([result, callback[1]]);
                    });
                }
            }
        );
    }
    // For retreiving from puzzles the user has created
    else if (req.body.type == "userspuzzles") {

        db.puzzlesByUserFromName(
            req.body.user,
            req.body.index,
            req.body.count,
            req.body.mode,
            (callback) => {
                if (callback == null) {
                    res.status(500).send(new Error("FAILURE"));
                } else {
                    db.formatPuzzleJSON(callback[0], (result) => {
                        // console.log(result);
                        res.status(200).json([result, callback[1]]);
                    });
                }
            }
        );
    }
});



//get the users current progress on a given puzzle
router.post("/puzzleprogress", authorization.authenticateToken, (req, res) => {
    let userid = req.user.userid;

    db.resumeOrNew([userid, req.body.puzzleid], (callback) => {
        if (callback[1] === null) {
            res.status(500).send(new Error("FAILURE"));
        } else {
            db.formatPuzzleJSON([callback[1]], (result) => {
                res.status(200).json(result);
            });
        }
    });
});

//get puzzle (default state) with given puzzleid
router.post("/puzzle", (req, res) => {
    db.getPuzzleID(req.body.puzzleid, (callback) => {
        if (callback === null) {
            //res.status(500).send(new Error("FAILURE"));
            res.status(404).send(new Error("Puzzle not found"));
        } else {
            db.formatPuzzleJSON([callback], (result) => {
                if (result != undefined) {
                    res.status(200).json(result[0]);
                }
            });
        }
    });
});

//to save progress of puzzle solving
router.post(
    "/savepuzzleprogress",
    authorization.authenticateToken,
    (req, res) => {
        let puzzle = req.body.puzzle;
        let userid = req.user.userid;
        values = [
            userid,
            puzzle.puzzleid,
            JSON.stringify(puzzle.progress),
            0,
            0,
            "",
            "",
            "",
        ];
        db.addUserPuzzleProgress(values, (callback) => {
            if (callback === true) {
                res.status(200).send("Success");
            } else {
                res.status(500).send(new Error("FAILURE"));
            }
        });
    }
);

// Add a puzzle to database - create puzzle handler
router.post("/addPuzzle", authorization.authenticateToken, (req, res) => {
    let puzzle = req.body;
    let userid = req.user.userid;
    if (puzzle.puzzletype == "sudoku") {
        let board = JSON.parse(JSON.stringify(puzzle.puzzledata));
        sudokusolver.runSolver(board, (callback) => {
            let id = uuidv1();

            //console.log("here")

            if (callback[0]) {
                let values = [
                    id, // ID
                    puzzle.puzzlename, // Name
                    puzzle.puzzledata, // Data
                    puzzle.difficulty, // Difficulty
                    callback[2], // Solution
                    "", // Date Created
                    userid, // Used ID
                    puzzle.puzzletype, // Type
                    puzzle.bgCSS, // Title CSS
                    0, // Rating
                    puzzle.puzzleImage, // Puzzle Image URL
                ];

                db.addPuzzle(values, (callback) => {
                    if (callback == true) {
                        res.status(200).send([true, id]);
                    } else {
                        res.status(500).send(new Error("FAILURE"));
                    }
                });
            } else {
                res.status(200).send(callback);
            }
        });
    }

    else {
        let id = uuidv1();
        let values = [
            id, // ID
            puzzle.puzzlename, // Name
            puzzle.puzzledata, // Data
            2, // Difficulty (always normal for a slides puzzle)
            puzzle.solution, // Solution
            "", // Date Created
            userid, // Used ID
            puzzle.puzzletype, // Type
            puzzle.bgCSS, // Title CSS
            0, // Rating
            puzzle.puzzleImage, // Puzzle Image URL
        ];

        db.addPuzzle(values, (callback) => {
            if (callback == true) {
                res.status(200).send([true, id]);
            } else {
                res.status(500).send(new Error("FAILURE"));
            }
        });
    }


});

// delete a puzzle
router.post("/deletePuzzle", authorization.authenticateToken, (req, res) => {
    let data = req.body;
    db.getPuzzleAuthor(data.puzzleid, (err, author) => {
        if (err) return res.status(500).send(new Error("FAILURE"));
        if (author === null) return res.status(404).json({ error: "Puzzle not found" });
        canModify(req.user.userid, author, (err2, allowed) => {
            if (!allowed) return res.status(403).json({ error: "Not allowed to delete this puzzle" });
            db.deletePuzzle([data.puzzleid], (callback) => {
                if (callback === null) {
                    res.status(500).send(new Error("FAILURE"));
                } else {
                    res.status(200).send("Success");
                }
            });
        });
    });
});

// get user's elevation
router.post("/getElevation", authorization.authenticateToken, (req, res) => {
    let values = [req.user.userid];
    db.getElevation(values, (callback) => {
        if (callback === null) {
            res.status(500).send(new Error("FAILURE"));
        } else {
            res.status(200).send(callback);
        }
    });
});

// Retrieves XP for a particular user 
router.post("/getLevel", authorization.authenticateToken, (req, res) => {
    let values = [req.user.userid];

    db.getXp(values, (callback) => {
        if (callback === null) {
            res.status(500).send(new Error("FAILURE"));
        } else {
            res.status(200).send(callback);
        }
    });
});

// the router to add the ratings
router.post("/addRating", authorization.authenticateToken, (req, res) => {
    let data = req.body;
    let puzzledata = JSON.stringify(data.puzzle.puzzledata);
    let userid = req.user.userid;

    let values = [data.userrating, userid, data.puzzleid, puzzledata];

    db.updateRatings(values, (callback) => {
        if (callback === null) {
            res.status(500).send(new Error("FAILURE"));
        } else {
            res.status(200).send("Success");
        }
    });
});

// Retrieves rating for a particular puzzle
router.post("/getRating", (req, res) => {
    let data = req.body;

    db.calculateRatings(data.puzzleid, (callback) => {
        if (callback[0] === false) {
            res.status(500).send(new Error("FAILURE"));
        } else {
            // console.log(callback[1]);
            res.status(200).json(callback[1]);
        }
    });
});

// Adds a comment object for a particular puzzle 
router.post("/addComment", authorization.authenticateToken, (req, res) => {
    let data = req.body;
    let userid = req.user.userid;

    let values = [
        // commentID, userID, puzzleID, date, comment
        uuidv1(),
        userid,
        data.puzzleid,
        0,
        data.comment,
    ];

    db.addComment(values, (callback) => {
        if (callback === null) {
            res.status(500).send(new Error("FAILURE"));
        } else {
            res.status(200).send("Success");
        }
    });
});

// Handles deleting a comment from a puzzle 
router.post("/removeComment", authorization.authenticateToken, (req, res) => {
    let data = req.body;
    let userid = req.user.userid;

    db.getCommentOwner(data.commentid, (err, owner) => {
        if (err) return res.status(500).send(new Error("FAILURE"));
        if (owner === null) return res.status(404).json({ error: "Comment not found" });
        canModify(userid, owner, (err2, allowed) => {
            if (!allowed) return res.status(403).json({ error: "Not allowed to remove this comment" });
            db.removeComment([userid, data.commentid], (callback) => {
                if (callback === null) {
                    res.status(500).send(new Error("FAILURE"));
                } else {
                    res.status(200).send("Success");
                }
            });
        });
    });
});

// retrieves all comments for a particular 
router.post("/getcomments", authorization.authenticateToken, (req, res) => {
    let data = req.body;

    db.getComments(data.puzzleid, (callback) => {
        if (callback[1] === null) {
            res.status(500).send(new Error("FAILURE"));
        } else {
            //console.log(callback)
            res.status(200).json(callback);
        }
    });
});

router.post("/submitPuzzle", authorization.authenticateToken, (req, res) => {
    let data = req.body;
    let hasSolvedBefore = data.hasSolvedBefore;
    let userid = req.user.userid;


    if (!hasSolvedBefore) {
        db.submitSolution([userid, data.puzzleid], (callback) => {
            if (callback[0]) {
                // this function's result a set of [boolean, level]
                // the boolean is for the success of the update
                // the level is for the level calculated
                db.updateXP([userid, data.puzzleid], (callback) => {
                    if (!callback[0]) {
                        res.status(400).send("User not found");
                    } else {
                        res.status(200).json(callback[0]);
                    }
                });
            }
        });
    } else {
        db.submitSolution([userid, data.puzzleid], (callback) => {
            if (callback[0]) {
                res.status(200).send(callback[0]);
            } else {
                res.status(400).send(callback[0]);
            }
        });
    }
});

// check if the puzzle has been solved before
router.post("/solvedBefore", authorization.authenticateToken, (req, res) => {
    let data = req.body;
    let userid = req.user.userid;

    db.solvedBefore([userid, data.puzzleid], (callback) => {
        res.status(200).send(callback[0]);
    });
});

router.post("/solvepuzzle", (req, res) => {
    let data = req.body;

    let board = sudokusolver.runSolver(data.puzzledata);

    if (board == null) {
        res.status(500).send(new Error("SOLUTION NOT FOUND"));
    } else {
        res.status(200).json(board);
    }
});

fs.chmodSync("./uploads", '0755');

/*
    AI generated functions
*/
const storage = multer.diskStorage({
    destination: "uploads/",
    filename: function (req, file, cb) {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, uniqueSuffix + path.extname(file.originalname));
    },
});

const upload = multer({ storage: storage });

router.post("/changePfp", authorization.authenticateToken, (req, res) => {
    let data = req.body;

    let values = [data.url, req.user.userid];

    db.addPfp(values, (callback) => {
        if (callback === null) {
            res.status(500).send(new Error("FAILURE"));
        } else {
            res.status(200).send("Success");
        }
    });
});

router.post("/upload", authorization.authenticateToken, upload.single("image"), async function (req, res) {
    if (!req.file) {
        return res.status(400).send("No file uploaded");
    }

    const file = req.file;
    const outputFilename = path.parse(file.filename).name + '.jpg';
    const outputPath = path.join("uploads", outputFilename);

    // The previous version threw inside .toBuffer's callback — that error
    // escaped the surrounding try/catch and could crash the process.
    try {
        const buffer = await sharp(file.path)
            .flatten({ background: { r: 255, g: 255, b: 255 } })
            .jpeg()
            .toBuffer();

        fs.writeFileSync(outputPath, buffer);
        fs.unlinkSync(file.path);

        res.status(200).send({ url: "/uploads/" + outputFilename });
    } catch (err) {
        console.error("upload sharp failed:", err.message);
        res.status(500).send("Error processing image");
    }
});

router.use("/uploads", express.static("uploads"));


router.post("/generateRandomSudoku", (req, res) => {

    const board = sudokusolver.generateRandomSudoku();
    if (board == null) {
        res.status(500).send(new Error("SOLUTION NOT FOUND"));
    } else {
        res.status(200).json(board);
    }

});

module.exports = router;
