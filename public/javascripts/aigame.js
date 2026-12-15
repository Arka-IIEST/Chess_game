// Play vs Computer
// Everything happens in this browser tab: chess.js keeps the rules,
// and Stockfish (running in a background "Web Worker") picks the computer's moves.

const chess = new Chess();
const boardElement = document.querySelector(".chessboard");
const statusElement = document.getElementById("status");
const gameOverElement = document.getElementById("gameOver");
const levelLabel = document.getElementById("levelLabel");
const undoButton = document.getElementById("undoBtn");
const newGameButton = document.getElementById("newGameBtn");

// ---------- Difficulty levels ----------
// skill: Stockfish "Skill Level" (0 = weakest, 20 = strongest)
// movetime: how long the engine may think, in milliseconds
// randomChance: how often Easy plays a random legal move instead (gives beginners a chance)
const LEVELS = {
    easy: { name: "Easy", skill: 0, depth: 1, movetime: 100, randomChance: 0.3 },
    medium: { name: "Medium", skill: 5, depth: 6, movetime: 300, randomChance: 0 },
    hard: { name: "Hard", skill: 12, depth: 12, movetime: 800, randomChance: 0 },
    max: { name: "Max", skill: 20, depth: 99, movetime: 1500, randomChance: 0 },
};
const level = LEVELS[window.AI_LEVEL] || LEVELS.medium;

// Your colour: "w", "b", or picked at random
const playerRole =
    window.AI_COLOR === "w" || window.AI_COLOR === "b"
        ? window.AI_COLOR
        : Math.random() < 0.5 ? "w" : "b";
const computerColor = playerRole === "w" ? "b" : "w";

levelLabel.textContent = `vs Computer (${level.name}) · You are ${playerRole === "w" ? "White" : "Black"}`;

// Player cards: the computer at the top, you at the bottom
const colorName = (c) => (c === "w" ? "White" : "Black");
document.getElementById("subTop").textContent = `${level.name} level · ${colorName(computerColor)}`;
document.getElementById("subBottom").textContent = colorName(playerRole);
document.getElementById("avatarTop").src = `/pieces/${computerColor}k.svg`;
document.getElementById("avatarBottom").src = `/pieces/${playerRole}k.svg`;

let draggedPiece = null;
let sourceSquare = null;
let selectedSquare = null; // e.g. "e2" when you have clicked one of your pieces
let legalTargets = []; // moves the selected piece can make (chess.js verbose moves)
let engineReady = false;
let thinking = false;
let searchId = 0; // ignore answers that belong to an old position (after Undo)
let engineSearching = false; // the engine is working on a move right now
let staleAnswers = 0; // engine answers we cancelled and must ignore

// ---------- Game history ----------
// The same secret player token as online games, so all your games show up together
let token = localStorage.getItem("chessPlayerToken");
if (!token) {
    token = Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem("chessPlayerToken", token);
}
// One id per page visit. If you Undo after the game ends and finish again,
// the saved game is updated instead of saved twice.
const clientGameId = Math.random().toString(36).slice(2) + Date.now().toString(36);
const gameStartedAt = Date.now();
const replayLink = document.getElementById("replayLink");

const saveFinishedGame = async () => {
    try {
        const response = await fetch("/api/ai-games", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                token,
                clientGameId,
                level: window.AI_LEVEL,
                color: playerRole,
                moves: chess.history(),
                startedAt: gameStartedAt,
            }),
        });
        if (!response.ok) return;
        const { id } = await response.json();
        replayLink.href = `/replay/${id}`;
        replayLink.classList.remove("hidden");
    } catch (err) {
        // Saving history is a bonus: the game itself still works without it
    }
};

// ---------- The engine ----------
const engine = new Worker("/engine/stockfish-19-lite-single.js");

engine.onmessage = (event) => {
    const line = typeof event.data === "string" ? event.data : "";

    if (line === "uciok") {
        engine.postMessage(`setoption name Skill Level value ${level.skill}`);
        engine.postMessage("isready");
    } else if (line === "readyok" && !engineReady) {
        engineReady = true;
        renderStatus();
        maybeComputerMove();
    } else if (line.startsWith("bestmove")) {
        engineSearching = false;
        if (staleAnswers > 0) {
            staleAnswers--; // answer to a cancelled question, ignore it
            return;
        }
        onEngineMove(line.split(" ")[1]);
    }
};

engine.onerror = () => {
    statusElement.textContent = "Could not load the computer player. Please refresh the page.";
};

engine.postMessage("uci");

// Ask the engine for a move if it is the computer's turn
const maybeComputerMove = () => {
    if (!engineReady || thinking || chess.game_over() || chess.turn() !== computerColor) return;

    thinking = true;
    searchId++;
    const myId = searchId;
    renderStatus();

    // Easy level: sometimes just play a random legal move
    if (Math.random() < level.randomChance) {
        const moves = chess.moves({ verbose: true });
        const pick = moves[Math.floor(Math.random() * moves.length)];
        setTimeout(() => {
            if (myId !== searchId) return;
            playComputerMove({ from: pick.from, to: pick.to, promotion: "q" });
        }, 400);
        return;
    }

    engineSearching = true;
    engine.postMessage(`position fen ${chess.fen()}`);
    engine.postMessage(`go depth ${level.depth} movetime ${level.movetime}`);
};

// The engine answers like "e7e5" or "e7e8q" (the last letter is a promotion piece)
const onEngineMove = (uciMove) => {
    if (!uciMove || uciMove === "(none)") {
        thinking = false;
        renderStatus();
        return;
    }
    // Wait a moment so the computer's move doesn't appear instantly
    const myId = searchId;
    setTimeout(() => {
        if (myId !== searchId) return;
        playComputerMove({
            from: uciMove.slice(0, 2),
            to: uciMove.slice(2, 4),
            promotion: uciMove[4] || "q",
        });
    }, 250);
};

const playComputerMove = (move) => {
    thinking = false;
    chess.move(move);
    afterMove();
};

// ---------- Your moves ----------
const tryPlayerMove = (from, to) => {
    if (thinking || chess.game_over() || chess.turn() !== playerRole) return;
    const result = chess.move({ from, to, promotion: "q" });
    if (!result) {
        renderBoard(); // illegal: snap the piece back
        return;
    }
    afterMove();
};

const afterMove = () => {
    selectedSquare = null;
    legalTargets = [];
    renderBoard();
    renderStatus();
    checkGameOver();
    maybeComputerMove();
};

// ---------- Game over ----------
const checkGameOver = () => {
    if (!chess.game_over()) {
        gameOverElement.classList.add("hidden");
        replayLink.classList.add("hidden");
        return;
    }
    saveFinishedGame();
    let text;
    if (chess.in_checkmate()) {
        text = chess.turn() === playerRole ? "Checkmate. The computer wins." : "Checkmate. You win! 🎉";
    } else if (chess.in_stalemate()) {
        text = "Draw by stalemate.";
    } else if (chess.in_threefold_repetition()) {
        text = "Draw by repetition.";
    } else if (chess.insufficient_material()) {
        text = "Draw: not enough pieces to checkmate.";
    } else {
        text = "Draw (50-move rule).";
    }
    gameOverElement.textContent = text;
    gameOverElement.classList.remove("hidden");
};

// ---------- Buttons ----------
// Undo takes back your last move and the computer's reply
undoButton.addEventListener("click", () => {
    searchId++; // cancel anything the computer was thinking about
    thinking = false;
    if (engineSearching) {
        staleAnswers++;
        engine.postMessage("stop");
    }
    chess.undo();
    if (chess.turn() !== playerRole) chess.undo();
    afterMove();
});

newGameButton.addEventListener("click", () => {
    const params = new URLSearchParams({ level: window.AI_LEVEL, color: window.AI_COLOR });
    window.location.href = `/ai?${params}`;
});

// ---------- Status text ----------
const renderStatus = () => {
    undoButton.disabled = chess.history().length === 0;
    if (!engineReady) {
        statusElement.textContent = "Loading the computer player…";
    } else if (chess.game_over()) {
        statusElement.textContent = "Game over";
    } else if (thinking || chess.turn() === computerColor) {
        statusElement.textContent = "Computer is thinking…";
    } else {
        statusElement.textContent = chess.in_check() ? "Your move · You are in check!" : "Your move";
    }
};

// ---------- Board (same look and controls as the multiplayer board) ----------
const toSquareName = (row, col) => `${String.fromCharCode(97 + col)}${8 - row}`;

const canMovePieceOn = (squareName) => {
    if (thinking || chess.game_over() || chess.turn() !== playerRole) return false;
    const piece = chess.get(squareName);
    return Boolean(piece && piece.color === playerRole);
};

const renderBoard = () => {
    const board = chess.board();
    boardElement.innerHTML = "";
    boardElement.classList.toggle("flipped", playerRole === "b");

    board.forEach((row, rowindex) => {
        row.forEach((square, squareindex) => {
            const squareName = toSquareName(rowindex, squareindex);
            const squareElement = document.createElement("div");
            squareElement.classList.add("square", (rowindex + squareindex) % 2 === 0 ? "light" : "dark");
            squareElement.dataset.square = squareName;

            if (square) {
                const pieceElement = document.createElement("div");
                pieceElement.classList.add("piece", square.color === "w" ? "white" : "black");
                pieceElement.innerText = getPieceUnicode(square);
                pieceElement.draggable = square.color === playerRole && !chess.game_over();
                if (pieceElement.draggable) pieceElement.classList.add("draggable");

                pieceElement.addEventListener("dragstart", (e) => {
                    if (!canMovePieceOn(squareName)) {
                        e.preventDefault();
                        return;
                    }
                    draggedPiece = pieceElement;
                    sourceSquare = squareName;
                    e.dataTransfer.setData("text/plain", "");
                    selectSquare(squareName);
                });

                pieceElement.addEventListener("dragend", () => {
                    draggedPiece = null;
                    sourceSquare = null;
                    clearSelection();
                });

                squareElement.appendChild(pieceElement);
            }

            squareElement.addEventListener("dragover", (e) => e.preventDefault());

            squareElement.addEventListener("drop", (e) => {
                e.preventDefault();
                if (draggedPiece && sourceSquare) {
                    const from = sourceSquare;
                    draggedPiece = null;
                    sourceSquare = null;
                    tryPlayerMove(from, squareName);
                }
            });

            // Click-to-move: click a piece, then click where it should go
            squareElement.addEventListener("click", () => onSquareClick(squareName));

            boardElement.appendChild(squareElement);
        });
    });

    BoardLook.decorate(boardElement, chess); // piece images, labels, last move, check
    showHighlights();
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
    if (selectedSquare && legalTargets.some((m) => m.to === squareName)) {
        tryPlayerMove(selectedSquare, squareName);
        return;
    }
    if (squareName === selectedSquare) {
        clearSelection();
        return;
    }
    selectSquare(squareName);
};

const getPieceUnicode = (square) => {
    const unicodePieces = {
        p: "♙", r: "♖", n: "♘", b: "♗", q: "♕", k: "♔",
        P: "♟︎", R: "♜", N: "♞", B: "♝", Q: "♛", K: "♚",
    };
    const pieceChar = square.color === "w" ? square.type.toLowerCase() : square.type.toUpperCase();
    return unicodePieces[pieceChar] || "";
};

renderBoard();
renderStatus();
