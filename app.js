const express = require("express");
const socket = require("socket.io");
const http = require("http");
const { Chess } = require("chess.js");
const path = require("path");
const crypto = require("crypto");
const store = require("./gamestore");

const app = express();
const server = http.createServer(app);
const io = socket(server);

app.set("view engine", "ejs");
app.use(express.static(path.join(__dirname, "public")));
app.use(express.json({ limit: "50kb" }));

// ---------- Game storage: one game per room ----------
// roomId -> { chess, players: { w, b }, clock, timer, result, cleanupTimer }
const games = new Map();

const ROOM_CLEANUP_MS = 10 * 60 * 1000; // delete empty rooms after 10 minutes

// Parse a time control like "5+3" (5 minutes, 3 seconds increment)
function parseTimeControl(tc) {
    const match = /^(\d{1,3})\+(\d{1,2})$/.exec(tc || "");
    if (!match) return null; // no clock (unlimited time)
    const minutes = Math.min(parseInt(match[1], 10), 180);
    const increment = Math.min(parseInt(match[2], 10), 60);
    if (minutes === 0) return null;
    return { initialMs: minutes * 60 * 1000, incMs: increment * 1000 };
}

function createGame(tc) {
    const control = parseTimeControl(tc);
    return {
        chess: new Chess(),
        players: { w: null, b: null },
        clock: control
            ? {
                  w: control.initialMs,
                  b: control.initialMs,
                  incMs: control.incMs,
                  label: tc,
                  running: false,
                  turnStartedAt: null,
              }
            : null,
        timer: null,
        result: null,
        cleanupTimer: null,
        // For game history: every move played, with both clocks after it
        id: store.newGameId(),
        moves: [], // [{ san: "e4", clock: { w, b } }]
        startedAt: null,
        saved: false,
        undos: { w: 0, b: 0 }, // take-backs used by each player (max MAX_UNDOS)
    };
}

function newRoomId() {
    return crypto.randomBytes(4).toString("hex"); // e.g. "a7f3k2c9"
}

// ---------- Pages ----------
app.get("/", (req, res) => {
    res.render("home", { title: "Chess Game" });
});

app.get("/new", (req, res) => {
    const tc = req.query.tc || "";
    const roomId = newRoomId();
    games.set(roomId, createGame(tc));
    res.redirect(`/game/${roomId}`);
});

app.get("/game/:roomId", (req, res) => {
    const { roomId } = req.params;
    if (!/^[a-z0-9]{4,32}$/i.test(roomId)) return res.redirect("/");
    res.render("index", { title: "Chess Game", roomId });
});

// Play vs Computer: the whole game runs in the browser, the server only sends the page
const AI_LEVELS = ["easy", "medium", "hard", "max"];
app.get("/ai", (req, res) => {
    const level = AI_LEVELS.includes(req.query.level) ? req.query.level : "medium";
    const color = ["w", "b"].includes(req.query.color) ? req.query.color : "random";
    res.render("ai", { title: "Play vs Computer", level, color });
});

// ---------- Game history pages ----------
app.get("/history", (req, res) => {
    res.render("history", { title: "My games" });
});

app.get("/replay/:gameId", (req, res) => {
    const { gameId } = req.params;
    if (!/^[a-f0-9]{6,32}$/.test(gameId)) return res.redirect("/history");
    res.render("replay", { title: "Game replay", gameId });
});

// The browser sends its secret token in the request body (not in the URL),
// and the server answers with the games that belong to that token.
app.post("/api/my-games", async (req, res) => {
    const id = store.playerId(req.body && req.body.token);
    if (!id) return res.status(400).json({ error: "Missing player token" });
    try {
        const games = await store.listGames(id);
        res.json(games.map((g) => publicGame(g, id)));
    } catch (err) {
        console.error("Could not load games:", err.message);
        res.status(500).json({ error: "Could not load games" });
    }
});

// One game with all its moves. Anyone with the link can watch the replay;
// the token is only used to know which side is "you".
app.post("/api/games/:gameId", async (req, res) => {
    try {
        const game = await store.getGame(req.params.gameId);
        if (!game) return res.status(404).json({ error: "Game not found" });
        const id = store.playerId(req.body && req.body.token);
        res.json(publicGame(game, id, true));
    } catch (err) {
        console.error("Could not load game:", err.message);
        res.status(500).json({ error: "Could not load game" });
    }
});

// Games against the computer happen in the browser, so the browser sends
// the moves here when the game ends. The server replays them to check they are legal.
app.post("/api/ai-games", async (req, res) => {
    const body = req.body || {};
    const id = store.playerId(body.token);
    const clientGameId = typeof body.clientGameId === "string" ? body.clientGameId : "";
    const color = body.color === "w" || body.color === "b" ? body.color : null;
    const level = AI_LEVELS.includes(body.level) ? body.level : null;
    const sans = Array.isArray(body.moves) ? body.moves : null;
    if (!id || !/^[a-z0-9]{6,40}$/.test(clientGameId) || !color || !level || !sans || sans.length > 1000) {
        return res.status(400).json({ error: "Bad game data" });
    }

    const chess = new Chess();
    try {
        for (const san of sans) {
            if (typeof san !== "string" || !chess.move(san)) throw new Error("illegal");
        }
    } catch (err) {
        return res.status(400).json({ error: "Illegal move in game" });
    }
    const result = describeResult(chess);
    if (!result) return res.status(400).json({ error: "Game is not over yet" });

    // Same browser game saved twice (e.g. after Undo) keeps the same id
    const gameId = crypto.createHash("sha256").update(id + clientGameId).digest("hex").slice(0, 12);
    const startedAt = new Date(Number(body.startedAt) || Date.now());
    const record = {
        _id: gameId,
        mode: "ai",
        aiLevel: level,
        whiteId: color === "w" ? id : null,
        blackId: color === "b" ? id : null,
        timeControl: null,
        result,
        winner: winnerOf(result),
        moves: chess.history().map((san) => ({ san, clock: null })),
        moveCount: chess.history().length,
        startedAt,
        endedAt: new Date(),
    };
    record.pgn = buildPgn(record);
    try {
        await store.saveGame(record);
        res.json({ id: gameId });
    } catch (err) {
        console.error("Could not save computer game:", err.message);
        res.status(500).json({ error: "Could not save game" });
    }
});

// What the browser is allowed to see: never the players' ids
function publicGame(game, viewerId, withMoves = false) {
    const yourColor = viewerId && game.whiteId === viewerId ? "w" : viewerId && game.blackId === viewerId ? "b" : null;
    const out = {
        id: game._id,
        mode: game.mode,
        aiLevel: game.aiLevel || null,
        computerColor: game.mode === "ai" ? (game.whiteId ? "b" : "w") : null,
        timeControl: game.timeControl,
        result: game.result,
        winner: game.winner,
        moveCount: game.moveCount,
        undos: game.undos || null,
        finalClock: game.finalClock || null,
        startedAt: game.startedAt,
        endedAt: game.endedAt,
        yourColor,
    };
    if (withMoves) {
        out.moves = game.moves;
        out.pgn = game.pgn;
    }
    return out;
}

function winnerOf(result) {
    if (/^White wins/.test(result)) return "w";
    if (/^Black wins/.test(result)) return "b";
    if (/^Draw/.test(result)) return "draw";
    return null; // abandoned
}

// PGN is the standard text format for chess games. Lichess, chess.com and
// most chess apps can open it for deeper analysis.
function buildPgn(record) {
    const pgnResult = { w: "1-0", b: "0-1", draw: "1/2-1/2" }[record.winner] || "*";
    const date = new Date(record.endedAt).toISOString().slice(0, 10).replace(/-/g, ".");
    const ai = record.mode === "ai" ? `Computer (${record.aiLevel})` : "Opponent";
    const headers = {
        Event: record.mode === "ai" ? "Game vs computer" : "Online game",
        Site: "Chess Game",
        Date: date,
        White: record.mode === "ai" && !record.whiteId ? ai : "White",
        Black: record.mode === "ai" && !record.blackId ? ai : "Black",
        Result: pgnResult,
        TimeControl: record.timeControl || "-",
        Termination: record.result,
    };
    let text = Object.entries(headers).map(([k, v]) => `[${k} "${String(v).replace(/"/g, "'")}"]`).join("\n");
    text += "\n\n";
    const parts = [];
    record.moves.forEach((m, i) => {
        if (i % 2 === 0) parts.push(`${i / 2 + 1}.`);
        parts.push(m.san);
    });
    parts.push(pgnResult);
    return text + parts.join(" ") + "\n";
}

// Save an online game once it has ended (or was abandoned).
// Games where Black never made a first move are not real games, so they are not saved.
async function recordOnlineGame(roomId, game) {
    if (game.saved || game.moves.length < 2) return;
    game.saved = true;
    const record = {
        _id: game.id,
        mode: "online",
        roomId,
        whiteId: store.playerId(game.players.w),
        blackId: store.playerId(game.players.b),
        timeControl: game.clock ? game.clock.label : null,
        result: game.result || "Game abandoned",
        winner: winnerOf(game.result || ""),
        moves: game.moves,
        moveCount: game.moves.length,
        undos: game.undos,
        // Clocks when the game ended (shows 0:00 for a player who ran out of time)
        finalClock: game.clock ? { w: Math.round(game.clock.w), b: Math.round(game.clock.b) } : null,
        startedAt: game.startedAt,
        endedAt: new Date(),
    };
    record.pgn = buildPgn(record);
    try {
        await store.saveGame(record);
        io.to(roomId).emit("gameSaved", game.id);
    } catch (err) {
        game.saved = false;
        console.error("Could not save game:", err.message);
    }
}

// ---------- Clock helpers ----------
function clockSnapshot(game) {
    if (!game.clock) return null;
    const c = game.clock;
    const turn = game.chess.turn();
    let w = c.w;
    let b = c.b;
    if (c.running) {
        const elapsed = Date.now() - c.turnStartedAt;
        if (turn === "w") w -= elapsed;
        else b -= elapsed;
    }
    return {
        w: Math.max(0, w),
        b: Math.max(0, b),
        turn,
        running: c.running,
        label: c.label,
    };
}

// Black gets this long to make their first move. If they don't,
// the game is aborted (nobody wins), like on Lichess and chess.com.
const FIRST_MOVE_MS = 30 * 1000;

function scheduleFlag(roomId, game) {
    clearTimeout(game.timer);
    if (!game.clock || !game.clock.running) return;
    const turn = game.chess.turn();
    const remaining = game.clock[turn];

    if (game.moves.length < 2) {
        game.timer = setTimeout(() => {
            endGame(roomId, game, "Game aborted: Black didn't make a first move");
        }, Math.min(remaining, FIRST_MOVE_MS));
        return;
    }

    game.timer = setTimeout(() => {
        game.clock[turn] = 0;
        game.clock.running = false;
        const winner = turn === "w" ? "Black" : "White";
        endGame(roomId, game, `${winner} wins on time`);
    }, remaining);
}

function endGame(roomId, game, result) {
    game.result = result;
    clearTimeout(game.timer);
    if (game.clock) {
        // freeze the clock at its current values
        const snap = clockSnapshot(game);
        game.clock.w = snap.w;
        game.clock.b = snap.b;
        game.clock.running = false;
    }
    io.to(roomId).emit("clock", clockSnapshot(game));
    io.to(roomId).emit("gameOver", result);
    recordOnlineGame(roomId, game);
}

function describeResult(chess) {
    if (chess.isCheckmate()) {
        return chess.turn() === "w" ? "Black wins by checkmate" : "White wins by checkmate";
    }
    if (chess.isStalemate()) return "Draw by stalemate";
    if (chess.isThreefoldRepetition()) return "Draw by repetition";
    if (chess.isInsufficientMaterial()) return "Draw by insufficient material";
    if (chess.isDraw()) return "Draw by 50-move rule";
    return null;
}

function roomStatus(game) {
    return {
        white: Boolean(game.players.w),
        black: Boolean(game.players.b),
    };
}

// ---------- Undo (take back) ----------
// Each player may take back their own move up to MAX_UNDOS times per game.
// No need to ask the opponent. If the opponent already replied, their reply
// is taken back too, so it's your turn again. Clocks are not turned back.
const MAX_UNDOS = 2;

function undoStatus(game) {
    return { w: MAX_UNDOS - game.undos.w, b: MAX_UNDOS - game.undos.b };
}

// ---------- Sockets ----------
io.on("connection", (sock) => {
    sock.on("joinRoom", ({ roomId, token } = {}) => {
        if (typeof roomId !== "string" || typeof token !== "string") return;
        if (!/^[a-z0-9]{4,32}$/i.test(roomId)) return;

        // A room opened directly by link (without /new) gets an untimed game
        if (!games.has(roomId)) games.set(roomId, createGame(""));
        const game = games.get(roomId);
        clearTimeout(game.cleanupTimer);

        sock.join(roomId);
        sock.data.roomId = roomId;
        sock.data.token = token;

        // Same token = same player, so a page refresh keeps your seat
        if (!game.players.w || game.players.w === token) {
            game.players.w = token;
            sock.data.role = "w";
            sock.emit("playerRole", "w");
        } else if (!game.players.b || game.players.b === token) {
            game.players.b = token;
            sock.data.role = "b";
            sock.emit("playerRole", "b");
        } else {
            sock.data.role = null;
            sock.emit("spectatorRole");
        }

        sock.emit("boardState", game.chess.fen());
        sock.emit("clock", clockSnapshot(game));
        if (game.result) sock.emit("gameOver", game.result);
        if (game.saved) sock.emit("gameSaved", game.id);
        sock.emit("undoStatus", undoStatus(game));
        io.to(roomId).emit("roomStatus", roomStatus(game));
    });

    sock.on("move", (move) => {
        const roomId = sock.data.roomId;
        const game = games.get(roomId);
        if (!game || game.result) return;

        const turn = game.chess.turn();
        if (sock.data.token !== game.players[turn]) return; // not your turn
        if (!game.players.w || !game.players.b) {
            sock.emit("invalidMove", move); // wait for opponent
            return;
        }

        let result;
        try {
            result = game.chess.move(move);
        } catch (err) {
            result = null;
        }
        if (!result) {
            sock.emit("invalidMove", move);
            return;
        }

        // Update clock for the player who just moved
        if (game.clock) {
            const c = game.clock;
            if (c.running) {
                c[turn] -= Date.now() - c.turnStartedAt;
                c[turn] += c.incMs;
            }
            // Clock starts after White's first move
            c.running = true;
            c.turnStartedAt = Date.now();
            scheduleFlag(roomId, game);
        }

        // Remember the move for game history
        if (!game.startedAt) game.startedAt = new Date();
        const snap = clockSnapshot(game);
        game.moves.push({
            san: result.san,
            clock: snap ? { w: Math.round(snap.w), b: Math.round(snap.b) } : null,
        });

        io.to(roomId).emit("boardState", game.chess.fen());
        io.to(roomId).emit("clock", clockSnapshot(game));

        const over = describeResult(game.chess);
        if (over) endGame(roomId, game, over);
    });

    sock.on("undo", () => {
        const roomId = sock.data.roomId;
        const game = games.get(roomId);
        const role = sock.data.role;
        if (!game || game.result || !role) return;
        if (sock.data.token !== game.players[role]) return;
        if (game.undos[role] >= MAX_UNDOS) return;

        // Your own last move: the newest move if you just moved,
        // otherwise the one before your opponent's reply
        const turn = game.chess.turn();
        const plies = turn === role ? 2 : 1;
        if (game.moves.length < plies) return; // you haven't moved yet

        // Charge the time used so far to the player whose clock was running
        if (game.clock && game.clock.running) {
            game.clock[turn] = Math.max(0, game.clock[turn] - (Date.now() - game.clock.turnStartedAt));
        }

        for (let i = 0; i < plies; i++) {
            game.chess.undo();
            game.moves.pop();
        }
        game.undos[role]++;

        if (game.clock) {
            if (game.moves.length === 0) {
                game.clock.running = false; // back to the start: clock waits for White's first move
            } else {
                game.clock.turnStartedAt = Date.now();
            }
            scheduleFlag(roomId, game);
        }

        io.to(roomId).emit("boardState", game.chess.fen());
        io.to(roomId).emit("clock", clockSnapshot(game));
        io.to(roomId).emit("undoStatus", undoStatus(game));
        io.to(roomId).emit("undoDone", { by: role, plies });
    });

    sock.on("disconnect", () => {
        const roomId = sock.data.roomId;
        const game = games.get(roomId);
        if (!game) return;

        // Keep the seat (so the player can refresh), but delete the room
        // once nobody has been connected for a while.
        const room = io.sockets.adapter.rooms.get(roomId);
        if (!room || room.size === 0) {
            game.cleanupTimer = setTimeout(() => {
                clearTimeout(game.timer);
                // Both players left before the game ended: save it as abandoned
                if (!game.result) recordOnlineGame(roomId, game);
                games.delete(roomId);
            }, ROOM_CLEANUP_MS);
        }
    });
});

const PORT = process.env.PORT || 3000;
store.connect().finally(() => {
    server.listen(PORT, () => {
        console.log(`Server running at http://localhost:${PORT}`);
    });
});
