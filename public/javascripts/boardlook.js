// Board looks, shared by the online, computer and replay boards.
// Each page draws its board as usual, then calls BoardLook.decorate(...)
// which adds: the drawn piece images, a-h / 1-8 labels on the edge,
// a highlight on the last move, and a red glow on a king in check.

const BoardLook = (() => {
    let lastPlacement = null; // piece positions the last time the board was drawn
    let lastMoveSquares = []; // squares that changed with the last move

    const squareName = (index) => `${String.fromCharCode(97 + (index % 8))}${8 - Math.floor(index / 8)}`;

    // "rnbqkbnr/pppppppp/8/..." -> 64 entries, one per square ("" = empty)
    const expandPlacement = (placement) => {
        const cells = [];
        placement.split("/").forEach((row) => {
            for (const ch of row) {
                if (/\d/.test(ch)) for (let i = 0; i < Number(ch); i++) cells.push("");
                else cells.push(ch);
            }
        });
        return cells;
    };

    // Works out the last move by comparing the new position with the previous one.
    // (The online game only receives positions from the server, not moves.)
    const trackLastMove = (chess) => {
        const placement = chess.fen().split(" ")[0];
        if (placement === lastPlacement) return;
        if (lastPlacement) {
            const before = expandPlacement(lastPlacement);
            const after = expandPlacement(placement);
            lastMoveSquares = [];
            after.forEach((cell, i) => {
                if (cell !== before[i]) lastMoveSquares.push(squareName(i));
            });
            // More than 4 changed squares is not a single move (e.g. joining a game in progress)
            if (lastMoveSquares.length > 4) lastMoveSquares = [];
        }
        lastPlacement = placement;
    };

    const findCheckedKing = (chess) => {
        if (!chess.in_check()) return null;
        const board = chess.board();
        for (let r = 0; r < 8; r++) {
            for (let c = 0; c < 8; c++) {
                const sq = board[r][c];
                if (sq && sq.type === "k" && sq.color === chess.turn()) return squareName(r * 8 + c);
            }
        }
        return null;
    };

    const addLabel = (squareElement, cls, text) => {
        const label = document.createElement("span");
        label.className = `coord ${cls}`;
        label.textContent = text;
        squareElement.appendChild(label);
    };

    // options.lastMove / options.check: set to false when the page draws these itself
    const decorate = (boardElement, chess, options = {}) => {
        const flipped = boardElement.classList.contains("flipped");
        if (options.lastMove !== false) trackLastMove(chess);
        const checkSquare = options.check === false ? null : findCheckedKing(chess);

        boardElement.querySelectorAll(".square").forEach((squareElement, index) => {
            const name = squareName(index);
            const row = Math.floor(index / 8);
            const col = index % 8;

            // Piece image
            const pieceElement = squareElement.querySelector(".piece");
            const piece = chess.get(name);
            if (pieceElement && piece) {
                pieceElement.classList.add(`p-${piece.color}${piece.type}`);
                pieceElement.textContent = "";
            }

            if (options.lastMove !== false && lastMoveSquares.includes(name)) squareElement.classList.add("last-move");
            if (name === checkSquare) squareElement.classList.add("in-check");

            // Edge labels: on the left and bottom edge as you look at the board
            const leftEdgeCol = flipped ? 7 : 0;
            const bottomEdgeRow = flipped ? 0 : 7;
            if (col === leftEdgeCol) addLabel(squareElement, "coord-rank", String(8 - row));
            if (row === bottomEdgeRow) addLabel(squareElement, "coord-file", String.fromCharCode(97 + col));
        });
    };

    return { decorate };
})();
