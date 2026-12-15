const express = require("express");
const socket = require("socket.io");
const http = require("http");
const { Chess } = require("chess.js");
const path = require("path");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = socket(server);

app.set("view engine", "ejs");
app.use(express.static(path.join(__dirname, "public")));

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

function scheduleFlag(roomId, game) {
    clearTimeout(game.timer);
    if (!game.clock || !game.clock.running) return;
    const turn = game.chess.turn();
    const remaining = game.clock[turn];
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

        io.to(roomId).emit("boardState", game.chess.fen());
        io.to(roomId).emit("clock", clockSnapshot(game));

        const over = describeResult(game.chess);
        if (over) endGame(roomId, game, over);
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
                games.delete(roomId);
            }, ROOM_CLEANUP_MS);
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}`);
});
