const socket = io();
const chess = new Chess();
const boardElement = document.querySelector(".chessboard");
const statusElement = document.getElementById("status");
const clockTop = document.getElementById("clockTop");
const clockBottom = document.getElementById("clockBottom");
const gameOverElement = document.getElementById("gameOver");
const copyLinkButton = document.getElementById("copyLink");

let draggedPiece = null;
let sourceSquare = null;
let playerRole = null;
let clockState = null; // { w, b, turn, running, label } from the server
let clockReceivedAt = 0;
let gameOver = false;

// A token that stays the same across page refreshes, so you keep your seat
let token = localStorage.getItem("chessPlayerToken");
if (!token) {
    token = Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem("chessPlayerToken", token);
}

// ---------- Board ----------
const renderBoard = () => {
    const board = chess.board();
    boardElement.innerHTML = "";

    if (playerRole === "b") {
        boardElement.classList.add("flipped");
    } else {
        boardElement.classList.remove("flipped");
    }

    board.forEach((row, rowindex) => {
        row.forEach((square, squareindex) => {
            const squareElement = document.createElement("div");
            squareElement.classList.add(
                "square",
                (rowindex + squareindex) % 2 === 0 ? "light" : "dark"
            );

            squareElement.dataset.row = rowindex;
            squareElement.dataset.col = squareindex;

            if (square) {
                const pieceElement = document.createElement("div");
                pieceElement.classList.add(
                    "piece",
                    square.color === "w" ? "white" : "black"
                );
                pieceElement.innerText = getPieceUnicode(square);
                pieceElement.draggable = !gameOver && playerRole === square.color;

                if (pieceElement.draggable) {
                    pieceElement.classList.add("draggable");
                }

                pieceElement.addEventListener("dragstart", (e) => {
                    if (pieceElement.draggable) {
                        draggedPiece = pieceElement;
                        sourceSquare = { row: rowindex, col: squareindex };
                        e.dataTransfer.setData("text/plain", "");
                    }
                });

                pieceElement.addEventListener("dragend", () => {
                    draggedPiece = null;
                    sourceSquare = null;
                });

                squareElement.appendChild(pieceElement);
            }

            squareElement.addEventListener("dragover", function (e) {
                e.preventDefault();
            });

            squareElement.addEventListener("drop", function (e) {
                e.preventDefault();
                if (draggedPiece) {
                    const targetSquare = {
                        row: parseInt(squareElement.dataset.row),
                        col: parseInt(squareElement.dataset.col),
                    };

                    handleMove(sourceSquare, targetSquare);
                }
            });

            boardElement.appendChild(squareElement);
        });
    });
};

const handleMove = (source, target) => {
    const move = {
        from: `${String.fromCharCode(97 + source.col)}${8 - source.row}`,
        to: `${String.fromCharCode(97 + target.col)}${8 - target.row}`,
        promotion: "q",
    };

    socket.emit("move", move);
};

const getPieceUnicode = (square) => {
    const unicodePieces = {
        p: "♙",
        r: "♖",
        n: "♘",
        b: "♗",
        q: "♕",
        k: "♔",
        P: "♟︎",
        R: "♜",
        N: "♞",
        B: "♝",
        Q: "♛",
        K: "♚",
    };

    if (!square) return "";

    const pieceChar =
        square.color === "w"
            ? square.type.toLowerCase()
            : square.type.toUpperCase();

    return unicodePieces[pieceChar] || "";
};

// ---------- Clock ----------
const formatTime = (ms) => {
    const totalSeconds = Math.ceil(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
};

const renderClock = () => {
    if (!clockState) {
        clockTop.style.display = "none";
        clockBottom.style.display = "none";
        return;
    }
    clockTop.style.display = "";
    clockBottom.style.display = "";

    // Count down locally between server updates
    let w = clockState.w;
    let b = clockState.b;
    if (clockState.running) {
        const elapsed = Date.now() - clockReceivedAt;
        if (clockState.turn === "w") w = Math.max(0, w - elapsed);
        else b = Math.max(0, b - elapsed);
    }

    // Your own clock is at the bottom
    const bottomColor = playerRole === "b" ? "b" : "w";
    const topColor = bottomColor === "w" ? "b" : "w";
    const times = { w, b };

    [
        [clockTop, topColor],
        [clockBottom, bottomColor],
    ].forEach(([el, color]) => {
        el.textContent = formatTime(times[color]);
        el.classList.toggle("active", clockState.running && clockState.turn === color);
        el.classList.toggle("low", times[color] < 20000);
    });
};

setInterval(renderClock, 200);

// ---------- Status text ----------
let roomStatus = { white: false, black: false };

const renderStatus = () => {
    if (gameOver) {
        statusElement.textContent = "Game over";
        return;
    }
    const roleText =
        playerRole === "w" ? "You are White" :
        playerRole === "b" ? "You are Black" : "You are watching";
    let waiting = "";
    if (!roomStatus.white || !roomStatus.black) {
        waiting = " · Waiting for opponent, share the invite link";
    } else {
        waiting = chess.turn() === playerRole ? " · Your move" : "";
    }
    const tc = clockState ? ` · ${clockState.label}` : "";
    statusElement.textContent = roleText + tc + waiting;
};

// ---------- Invite link ----------
copyLinkButton.addEventListener("click", async () => {
    try {
        await navigator.clipboard.writeText(window.location.href);
        copyLinkButton.textContent = "Link copied!";
    } catch (err) {
        prompt("Copy this link:", window.location.href);
    }
    setTimeout(() => (copyLinkButton.textContent = "Copy invite link"), 2000);
});

// ---------- Socket events ----------
socket.on("connect", () => {
    socket.emit("joinRoom", { roomId: window.ROOM_ID, token });
});

socket.on("playerRole", function (role) {
    playerRole = role;
    renderBoard();
    renderStatus();
});

socket.on("spectatorRole", function () {
    playerRole = null;
    renderBoard();
    renderStatus();
});

socket.on("boardState", function (fen) {
    chess.load(fen);
    renderBoard();
    renderStatus();
});

socket.on("clock", function (state) {
    clockState = state;
    clockReceivedAt = Date.now();
    renderClock();
    renderStatus();
});

socket.on("roomStatus", function (status) {
    roomStatus = status;
    renderStatus();
});

socket.on("gameOver", function (result) {
    gameOver = true;
    gameOverElement.textContent = result;
    gameOverElement.classList.remove("hidden");
    renderBoard();
    renderStatus();
});

socket.on("invalidMove", function () {
    renderBoard(); // snap the piece back
});

renderBoard();
