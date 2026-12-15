// Replay page: shows a saved game and lets you step through it move by move

const boardElement = document.querySelector(".chessboard");
const moveListElement = document.getElementById("moveList");
const moveInfoElement = document.getElementById("moveInfo");

const token = localStorage.getItem("chessPlayerToken") || "";
const LEVEL_NAMES = { easy: "Easy", medium: "Medium", hard: "Hard", max: "Max" };

let game = null;
let positions = []; // positions[i] = the board after i moves (positions[0] = start)
let current = 0; // which position is on screen
let flipped = false;
let names = { w: "White", b: "Black" };
let thinkTimes = []; // seconds each move took (online games with a clock)

// ---------- Load the game ----------
const loadGame = async () => {
    try {
        const response = await fetch(`/api/games/${window.GAME_ID}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token }),
        });
        if (response.status === 404) throw new Error("This game was not found.");
        if (!response.ok) throw new Error("Could not load this game. Please refresh the page.");
        game = await response.json();
    } catch (err) {
        document.getElementById("title").textContent = err.message;
        return;
    }

    // Play every move on a fresh board and remember each position
    const chess = new Chess();
    positions = [{ fen: chess.fen(), lastMove: null }];
    for (const move of game.moves) {
        const result = chess.move(move.san);
        if (!result) break;
        positions.push({ fen: chess.fen(), lastMove: { from: result.from, to: result.to }, san: result.san });
    }

    // Names from your point of view
    const opponent = game.mode === "ai" ? `Computer (${LEVEL_NAMES[game.aiLevel] || game.aiLevel})` : "Opponent";
    if (game.yourColor) {
        names[game.yourColor] = "You";
        names[game.yourColor === "w" ? "b" : "w"] = opponent;
    } else if (game.computerColor) {
        names = { w: "Player", b: "Player" };
        names[game.computerColor] = opponent;
    }
    flipped = game.yourColor === "b"; // your pieces at the bottom

    computeThinkTimes();
    renderHeader();
    renderMoveList();
    goTo(positions.length - 1); // open at the final position
};

// How long each move took, worked out from the clock after each move.
// Big numbers show where someone thought hard (or got into time trouble).
const computeThinkTimes = () => {
    const tc = /^(\d+)\+(\d+)$/.exec(game.timeControl || "");
    if (!tc || !game.moves.every((m) => m.clock)) return;
    const initial = Number(tc[1]) * 60000;
    const inc = Number(tc[2]) * 1000;
    const previous = { w: initial, b: initial };
    thinkTimes = game.moves.map((move, i) => {
        const color = i % 2 === 0 ? "w" : "b";
        // White's first move is free (the clock starts after it)
        const spent = i === 0 ? 0 : previous[color] - move.clock[color] + inc;
        previous[color] = move.clock[color];
        return Math.max(0, spent / 1000);
    });
    document.getElementById("thinkHint").textContent = " · small numbers = seconds spent";
};

// ---------- Header ----------
const renderHeader = () => {
    let outcome;
    if (!game.winner) outcome = "Game abandoned";
    else if (game.winner === "draw") outcome = "Draw";
    else if (game.yourColor) outcome = game.winner === game.yourColor ? "You won 🎉" : "You lost";
    else outcome = game.winner === "w" ? "White won" : "Black won";

    document.getElementById("title").textContent = `${names.w} (White) vs ${names.b} (Black) · ${outcome}`;
    const when = new Date(game.endedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const parts = [game.result, when];
    if (game.timeControl) parts.push(`⏱ ${game.timeControl}`);
    if (game.undos && (game.undos.w || game.undos.b)) {
        parts.push(`Undos used: ${names.w} ${game.undos.w}, ${names.b} ${game.undos.b}`);
    }
    document.getElementById("subtitle").textContent = parts.join(" · ");
};

// ---------- Move list ----------
const formatThink = (seconds) => {
    if (seconds === undefined) return "";
    const text = seconds >= 60 ? `${Math.floor(seconds / 60)}m${Math.round(seconds % 60)}s` : `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
    return `<span class="think ${seconds >= 30 ? "slow" : ""}">${text}</span>`;
};

const renderMoveList = () => {
    let html = "";
    for (let i = 1; i < positions.length; i += 2) {
        html += `<span class="move-no">${(i + 1) / 2}.</span>`;
        html += `<span><span class="move" data-index="${i}">${positions[i].san}</span>${formatThink(thinkTimes[i - 1])}</span>`;
        if (positions[i + 1]) {
            html += `<span><span class="move" data-index="${i + 1}">${positions[i + 1].san}</span>${formatThink(thinkTimes[i])}</span>`;
        } else {
            html += "<span></span>";
        }
    }
    if (!html) html = `<span class="move-none">No moves were played.</span>`;
    moveListElement.innerHTML = html;
    moveListElement.querySelectorAll(".move").forEach((el) => {
        el.addEventListener("click", () => goTo(Number(el.dataset.index)));
    });
};

// ---------- Show one position ----------
const goTo = (index) => {
    current = Math.max(0, Math.min(index, positions.length - 1));
    renderBoard();
    renderClocks();

    moveListElement.querySelectorAll(".move").forEach((el) => {
        el.classList.toggle("current", Number(el.dataset.index) === current);
    });
    const currentMove = moveListElement.querySelector(".move.current");
    if (currentMove) currentMove.scrollIntoView({ block: "nearest" });

    if (current === 0) {
        moveInfoElement.textContent = "Starting position";
    } else {
        const moveNumber = Math.ceil(current / 2);
        const color = current % 2 === 1 ? "w" : "b";
        const dots = color === "w" ? "." : "...";
        moveInfoElement.textContent = `${moveNumber}${dots} ${positions[current].san} played by ${names[color]}`;
    }

    document.getElementById("firstBtn").disabled = current === 0;
    document.getElementById("prevBtn").disabled = current === 0;
    document.getElementById("nextBtn").disabled = current === positions.length - 1;
    document.getElementById("lastBtn").disabled = current === positions.length - 1;
};

const renderBoard = () => {
    const position = positions[current];
    const chess = new Chess(position.fen);
    const board = chess.board();
    boardElement.innerHTML = "";
    boardElement.classList.toggle("flipped", flipped);

    // Find the king that is in check, if any
    let checkSquare = null;
    if (chess.in_check()) {
        board.forEach((row, r) =>
            row.forEach((sq, c) => {
                if (sq && sq.type === "k" && sq.color === chess.turn()) checkSquare = toSquareName(r, c);
            })
        );
    }

    board.forEach((row, rowindex) => {
        row.forEach((square, colindex) => {
            const name = toSquareName(rowindex, colindex);
            const squareElement = document.createElement("div");
            squareElement.classList.add("square", (rowindex + colindex) % 2 === 0 ? "light" : "dark");
            if (position.lastMove && (name === position.lastMove.from || name === position.lastMove.to)) {
                squareElement.classList.add("last-move");
            }
            if (name === checkSquare) squareElement.classList.add("in-check");
            if (square) {
                const pieceElement = document.createElement("div");
                pieceElement.classList.add("piece", square.color === "w" ? "white" : "black");
                pieceElement.innerText = getPieceUnicode(square);
                squareElement.appendChild(pieceElement);
            }
            boardElement.appendChild(squareElement);
        });
    });
    BoardLook.decorate(boardElement, chess, { lastMove: false, check: false }); // piece images and labels

    // Player names next to the right side of the board
    const bottom = flipped ? "b" : "w";
    const top = bottom === "w" ? "b" : "w";
    document.getElementById("nameTop").textContent = `${top === "w" ? "♔" : "♚"} ${names[top]}`;
    document.getElementById("nameBottom").textContent = `${bottom === "w" ? "♔" : "♚"} ${names[bottom]}`;
};

// Clock times as they were right after the move on screen
const renderClocks = () => {
    const clockTop = document.getElementById("clockTop");
    const clockBottom = document.getElementById("clockBottom");
    const tc = /^(\d+)\+(\d+)$/.exec(game.timeControl || "");
    if (!tc || !game.moves.every((m) => m.clock)) return;

    const initial = Number(tc[1]) * 60000;
    let times = current === 0 ? { w: initial, b: initial } : game.moves[current - 1].clock;
    // On the final position, show the clocks as they were when the game ended
    if (current === positions.length - 1 && game.finalClock) times = game.finalClock;
    const toMove = current % 2 === 0 ? "w" : "b";
    const bottom = flipped ? "b" : "w";
    const top = bottom === "w" ? "b" : "w";
    [
        [clockTop, top],
        [clockBottom, bottom],
    ].forEach(([el, color]) => {
        el.classList.remove("hidden");
        el.textContent = formatTime(times[color]);
        el.classList.toggle("active", color === toMove && current < positions.length - 1);
    });
};

const formatTime = (ms) => {
    const totalSeconds = Math.ceil(ms / 1000);
    return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
};

const toSquareName = (row, col) => `${String.fromCharCode(97 + col)}${8 - row}`;

const getPieceUnicode = (square) => {
    const unicodePieces = {
        p: "♙", r: "♖", n: "♘", b: "♗", q: "♕", k: "♔",
        P: "♟︎", R: "♜", N: "♞", B: "♝", Q: "♛", K: "♚",
    };
    const pieceChar = square.color === "w" ? square.type.toLowerCase() : square.type.toUpperCase();
    return unicodePieces[pieceChar] || "";
};

// ---------- Buttons and keys ----------
document.getElementById("firstBtn").addEventListener("click", () => goTo(0));
document.getElementById("prevBtn").addEventListener("click", () => goTo(current - 1));
document.getElementById("nextBtn").addEventListener("click", () => goTo(current + 1));
document.getElementById("lastBtn").addEventListener("click", () => goTo(positions.length - 1));
document.getElementById("flipBtn").addEventListener("click", () => {
    flipped = !flipped;
    goTo(current);
});

document.addEventListener("keydown", (e) => {
    if (!game) return;
    if (e.key === "ArrowLeft") goTo(current - 1);
    else if (e.key === "ArrowRight") goTo(current + 1);
    else if (e.key === "Home") goTo(0);
    else if (e.key === "End") goTo(positions.length - 1);
    else return;
    e.preventDefault();
});

const flash = (button, text) => {
    const old = button.textContent;
    button.textContent = text;
    setTimeout(() => (button.textContent = old), 2000);
};

document.getElementById("downloadPgn").addEventListener("click", () => {
    if (!game) return;
    const blob = new Blob([game.pgn], { type: "application/x-chess-pgn" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `chess-game-${game.id}.pgn`;
    link.click();
    URL.revokeObjectURL(link.href);
});

document.getElementById("copyPgn").addEventListener("click", async (e) => {
    if (!game) return;
    try {
        await navigator.clipboard.writeText(game.pgn);
        flash(e.target, "Copied!");
    } catch (err) {
        prompt("Copy the PGN:", game.pgn);
    }
});

document.getElementById("copyLink").addEventListener("click", async (e) => {
    try {
        await navigator.clipboard.writeText(window.location.href);
        flash(e.target, "Link copied!");
    } catch (err) {
        prompt("Copy this link:", window.location.href);
    }
});

loadGame();
