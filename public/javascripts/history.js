// "My games" page: asks the server for the games saved under this browser's player code

let token = localStorage.getItem("chessPlayerToken");
if (!token) {
    token = Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem("chessPlayerToken", token);
}

const gamesElement = document.getElementById("games");
const summaryElement = document.getElementById("summary");

const LEVEL_NAMES = { easy: "Easy", medium: "Medium", hard: "Hard", max: "Max" };

// "Won", "Lost", "Draw" or "Abandoned", from your side of the board
const outcomeFor = (game) => {
    if (!game.winner) return { text: "Abandoned", css: "bg-zinc-600" };
    if (game.winner === "draw") return { text: "Draw", css: "bg-zinc-500" };
    if (game.winner === game.yourColor) return { text: "Won", css: "bg-emerald-600" };
    return { text: "Lost", css: "bg-red-600" };
};

const escapeHtml = (text) =>
    String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const renderGames = (games) => {
    if (games.length === 0) {
        gamesElement.innerHTML = `<div class="text-zinc-400">No finished games yet. Play one and it will show up here.</div>`;
        return;
    }

    const counts = { Won: 0, Lost: 0, Draw: 0 };
    games.forEach((g) => {
        const o = outcomeFor(g).text;
        if (o in counts) counts[o]++;
    });
    summaryElement.textContent = `${games.length} games · ${counts.Won} won · ${counts.Lost} lost · ${counts.Draw} drawn`;

    gamesElement.innerHTML = games
        .map((game) => {
            const outcome = outcomeFor(game);
            const opponent = game.mode === "ai" ? `🤖 Computer (${LEVEL_NAMES[game.aiLevel] || game.aiLevel})` : "👤 Online opponent";
            const colour = game.yourColor === "w" ? "♔ White" : "♚ Black";
            const when = new Date(game.endedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
            const tc = game.timeControl ? `⏱ ${game.timeControl}` : game.mode === "ai" ? "" : "No clock";
            return `
            <a href="/replay/${game.id}" class="flex items-center gap-3 p-3 rounded-lg bg-zinc-800 hover:bg-zinc-700">
                <span class="w-24 text-center text-sm font-semibold px-2 py-1 rounded ${outcome.css}">${outcome.text}</span>
                <span class="flex-1">
                    <span class="block">${opponent} · you played ${colour}</span>
                    <span class="block text-xs text-zinc-400">${escapeHtml(game.result)} · ${Math.ceil(game.moveCount / 2)} moves ${tc ? "· " + tc : ""}</span>
                </span>
                <span class="text-xs text-zinc-400 text-right">${when}<br><span class="text-emerald-400">Replay ▶</span></span>
            </a>`;
        })
        .join("");
};

const loadGames = async () => {
    try {
        const response = await fetch("/api/my-games", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token }),
        });
        if (!response.ok) throw new Error();
        renderGames(await response.json());
    } catch (err) {
        gamesElement.innerHTML = `<div class="text-red-400">Could not load your games. Please refresh the page.</div>`;
    }
};

// ---------- Player code (to move your history to another device) ----------
const myCode = document.getElementById("myCode");
myCode.value = token;

document.getElementById("showCode").addEventListener("click", (e) => {
    const hidden = myCode.type === "password";
    myCode.type = hidden ? "text" : "password";
    e.target.textContent = hidden ? "Hide" : "Show";
});

document.getElementById("copyCode").addEventListener("click", async (e) => {
    try {
        await navigator.clipboard.writeText(token);
        e.target.textContent = "Copied!";
    } catch (err) {
        myCode.type = "text";
        myCode.select();
    }
    setTimeout(() => (e.target.textContent = "Copy"), 2000);
});

document.getElementById("useCode").addEventListener("click", () => {
    const code = document.getElementById("newCode").value.trim();
    if (code.length < 8 || code.length > 200) {
        alert("That doesn't look like a player code.");
        return;
    }
    if (!confirm("Use this player code in this browser? Games saved under this browser's current code will no longer show here.")) return;
    localStorage.setItem("chessPlayerToken", code);
    location.reload();
});

loadGames();
