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
let selectedSquare = null; // e.g. "e2" when you have clicked one of your pieces
let legalTargets = []; // moves the selected piece can make (chess.js verbose moves)
let undosLeft = { w: 2, b: 2 }; // take-backs each player still has, from the server
const undoButton = document.getElementById("undoBtn");
const noticeElement = document.getElementById("notice");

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
            squareElement.dataset.square = toSquareName(rowindex, squareindex);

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
                        // Show where this piece can go while dragging too
                        selectSquare(toSquareName(rowindex, squareindex));
                    }
                });

                pieceElement.addEventListener("dragend", () => {
                    draggedPiece = null;
                    sourceSquare = null;
                    clearSelection();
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
                    clearSelection();
                }
            });

            // Click-to-move: click a piece, then click where it should go
            squareElement.addEventListener("click", function () {
                onSquareClick(squareElement.dataset.square);
            });

            boardElement.appendChild(squareElement);
        });
    });

    BoardLook.decorate(boardElement, chess); // piece images, labels, last move, check
    showHighlights();
};

// ---------- Click-to-move and move highlights ----------
const toSquareName = (row, col) => `${String.fromCharCode(97 + col)}${8 - row}`;

const canMovePieceOn = (squareName) => {
    if (gameOver || !playerRole || chess.turn() !== playerRole) return false;
    const piece = chess.get(squareName);
    return Boolean(piece && piece.color === playerRole);
};

const selectSquare = (squareName) => {
    if (!canMovePieceOn(squareName)) {
        clearSelection();
        return;
    }
    selectedSquare = squareName;
    legalTargets = chess.moves({ square: squareName, verbose: true });
    showHighlights();
};

const clearSelection = () => {
    selectedSquare = null;
    legalTargets = [];
    showHighlights();
};

// Paint the selected square and put a dot (or a ring, for captures)
// on every square the selected piece can move to
const showHighlights = () => {
    boardElement.querySelectorAll(".square").forEach((el) => {
        const name = el.dataset.square;
        const move = legalTargets.find((m) => m.to === name);
        el.classList.toggle("selected", name === selectedSquare);
        el.classList.toggle("move-target", Boolean(move) && !move.captured);
        el.classList.toggle("capture-target", Boolean(move && move.captured));
    });
};

const onSquareClick = (squareName) => {
    if (draggedPiece) return;

    // A piece is selected and you clicked one of its legal squares: move there
    if (selectedSquare && legalTargets.some((m) => m.to === squareName)) {
        socket.emit("move", { from: selectedSquare, to: squareName, promotion: "q" });
        clearSelection();
        return;
    }

    // Clicking the selected piece again unselects it
    if (squareName === selectedSquare) {
        clearSelection();
        return;
    }

    // Otherwise select the clicked piece (if it is yours), or clear the selection
    selectSquare(squareName);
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

// Names on the player cards: you at the bottom, your opponent at the top
const renderPlayers = () => {
    const bottom = playerRole === "b" ? "b" : "w";
    const top = bottom === "w" ? "b" : "w";
    const colorName = (c) => (c === "w" ? "White" : "Black");
    const joined = (c) => (c === "w" ? roomStatus.white : roomStatus.black);
    const set = (slot, color, name) => {
        document.getElementById(`name${slot}`).textContent = name;
        document.getElementById(`sub${slot}`).textContent =
            colorName(color) + (joined(color) ? "" : " · not joined yet");
        document.getElementById(`avatar${slot}`).src = `/pieces/${color}k.svg`;
    };
    if (playerRole) {
        set("Top", top, "Opponent");
        set("Bottom", bottom, "You");
    } else {
        set("Top", top, colorName(top));
        set("Bottom", bottom, colorName(bottom));
    }
};

const renderStatus = () => {
    renderPlayers();
    if (gameOver) {
        statusElement.textContent = "Game over";
        renderUndoButton();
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
        // Black's first move in a timed game: 30 seconds, or the game is aborted
        const blackFirstMove = clockState && clockState.running && chess.turn() === "b" && chess.fen().endsWith(" 1");
        if (blackFirstMove) {
            waiting = playerRole === "b"
                ? " · Your move: play within 30 seconds or the game is aborted"
                : " · Waiting for Black's first move";
        }
    }
    const tc = clockState ? ` · ${clockState.label}` : "";
    statusElement.textContent = roleText + tc + waiting;
    renderUndoButton();
};

// ---------- Undo (take back your last move, 2 per game) ----------
// How many moves have been played, worked out from the board position
const pliesPlayed = () => {
    const fullMove = Number(chess.fen().split(" ")[5]);
    return (fullMove - 1) * 2 + (chess.turn() === "b" ? 1 : 0);
};

const renderUndoButton = () => {
    if (!playerRole) {
        undoButton.classList.add("hidden");
        return;
    }
    undoButton.classList.remove("hidden");
    const left = undosLeft[playerRole];
    const youHaveMoved = pliesPlayed() >= (playerRole === "w" ? 1 : 2);
    undoButton.textContent = `↶ Undo (${left} left)`;
    undoButton.disabled = gameOver || left <= 0 || !youHaveMoved;
};

undoButton.addEventListener("click", () => {
    socket.emit("undo");
});

let noticeTimer = null;
const showNotice = (text) => {
    noticeElement.textContent = text;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => (noticeElement.textContent = ""), 5000);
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
    selectedSquare = null;
    legalTargets = [];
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
    selectedSquare = null;
    legalTargets = [];
    gameOverElement.textContent = result;
    gameOverElement.classList.remove("hidden");
    renderBoard();
    renderStatus();
});

// The server saved this game to your history: offer a link to replay it
socket.on("gameSaved", function (gameId) {
    const link = document.getElementById("replayLink");
    link.href = `/replay/${gameId}`;
    link.classList.remove("hidden");
});

socket.on("undoStatus", function (status) {
    undosLeft = status;
    renderUndoButton();
});

socket.on("undoDone", function ({ by, plies }) {
    const who = by === playerRole ? "You" : by === "w" ? "White" : "Black";
    const what = plies === 2 ? "took back their last move (and the reply to it)" : "took back their last move";
    showNotice(`${who === "You" ? "You took back your last move" : `${who} ${what}`}.`);
});

socket.on("invalidMove", function () {
    renderBoard(); // snap the piece back
});

renderBoard();
