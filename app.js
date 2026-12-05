const express = require("express");
const socket = require("socket.io");
const http = require("http");
const { Chess } = require("chess.js");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = socket(server);

const chess = new Chess();
let players = {};

app.set("view engine", "ejs");
app.use(express.static(path.join(__dirname, "public")));

app.get("/", (req, res) => {
    res.render("index", { title: "Chess Game" });
});

io.on("connection", function (unique) {
    console.log("connected:", unique.id);

    if (!players.white) {
        players.white = unique.id;
        unique.emit("playerRole", "w");
    } else if (!players.black) {
        players.black = unique.id;
        unique.emit("playerRole", "b");
    } else {
        unique.emit("spectatorRole");
    }

    // Sync current board state immediately upon connection
    unique.emit("boardState", chess.fen());

    unique.on("disconnect", function () {
        if (unique.id === players.white) {
            delete players.white;
        } else if (unique.id === players.black) {
            delete players.black;
        }
    });

    unique.on("move", (move) => {
        try {
            if (chess.turn() === "w" && unique.id !== players.white) return;
            if (chess.turn() === "b" && unique.id !== players.black) return;

            const result = chess.move(move);
            if (result) {
                io.emit("boardState", chess.fen());
            } else {
                console.log("Invalid move:", move);
                unique.emit("invalidMove", move);
            }
        } catch (err) {
            console.log(err);
            unique.emit("invalidMove", move);
        }
    });
});

server.listen(3000, () => {
    console.log("Server running at http://localhost:3000");
});