// Saves finished games so players can look at them again later.
//
// On Render's free plan the server's own disk is wiped on every restart,
// so games are kept in a MongoDB Atlas database instead.
// Put the database address in the MONGODB_URI environment variable.
// Without it (for example on your own computer) games are kept in memory
// only, and they disappear when the server stops.

const crypto = require("crypto");
const { MongoClient } = require("mongodb");

let collection = null; // MongoDB collection, when connected
const memoryGames = []; // fallback when there is no database

// We never store a player's secret token itself, only a scrambled
// version of it (a "hash"). Even if someone saw the database,
// they could not use it to pretend to be that player.
function playerId(token) {
    if (typeof token !== "string" || token.length < 8 || token.length > 200) return null;
    return crypto.createHash("sha256").update(token).digest("hex");
}

function newGameId() {
    return crypto.randomBytes(6).toString("hex"); // e.g. "3f9a1c0b7e2d"
}

async function connect() {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
        console.warn("MONGODB_URI is not set: game history is kept in memory only.");
        return;
    }
    try {
        const client = new MongoClient(uri);
        await client.connect();
        collection = client.db(process.env.MONGODB_DB || "chess").collection("games");
        // Indexes make "find my games" fast even with many games saved
        await collection.createIndex({ whiteId: 1, endedAt: -1 });
        await collection.createIndex({ blackId: 1, endedAt: -1 });
        console.log("Connected to MongoDB: game history is saved.");
    } catch (err) {
        console.error("Could not connect to MongoDB, game history is kept in memory only:", err.message);
        collection = null;
    }
}

// Save (or update) one game. `game._id` must be set.
async function saveGame(game) {
    if (collection) {
        await collection.replaceOne({ _id: game._id }, game, { upsert: true });
        return;
    }
    const index = memoryGames.findIndex((g) => g._id === game._id);
    if (index >= 0) memoryGames[index] = game;
    else memoryGames.push(game);
}

async function getGame(id) {
    if (typeof id !== "string" || !/^[a-f0-9]{6,32}$/.test(id)) return null;
    if (collection) return collection.findOne({ _id: id });
    return memoryGames.find((g) => g._id === id) || null;
}

// The newest games this player played, as White or Black
async function listGames(id, limit = 100) {
    if (!id) return [];
    const fields = { moves: 0, pgn: 0 }; // the list page doesn't need every move
    if (collection) {
        return collection
            .find({ $or: [{ whiteId: id }, { blackId: id }] }, { projection: fields })
            .sort({ endedAt: -1 })
            .limit(limit)
            .toArray();
    }
    return memoryGames
        .filter((g) => g.whiteId === id || g.blackId === id)
        .sort((a, b) => b.endedAt - a.endedAt)
        .slice(0, limit)
        .map(({ moves, pgn, ...rest }) => rest);
}

module.exports = { connect, saveGame, getGame, listGames, playerId, newGameId };
