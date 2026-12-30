import express from "express";
import { createDataPlanCursorCodec } from "./dataPlanCursor.js";
import { safePublicUrl } from "./safePublicUrl.js";
import { createAdminReadAccessMiddleware } from "./adminReadAccessAudit.js";
import { inspectServiceAvailability } from "./catalogueAvailability.js";

const GAME_PAGE_SIZE = 24;
const PACK_PAGE_SIZE = 24;
const ADMIN_PAGE_SIZE = 50;
const GAME_SCOPES = {
  customerGames: { networkId: "games", category: "active_games" },
  adminGames: { networkId: "admin_all", category: "admin_games" },
  adminPacks: { networkId: "admin_all", category: "admin_game_packs" },
};

function validDocumentId(value) {
  return typeof value === "string" && value.length > 0
    && value !== "." && value !== ".." && !value.includes("/")
    && !/^__.*__$/.test(value) && Buffer.byteLength(value, "utf8") <= 1500;
}

function mapGame({ id, data = {} }) {
  return {
    id, name: String(data.name || ""), description: String(data.description || ""),
    imageUrl: safePublicUrl(data.imageUrl), playerIdLabel: String(data.playerIdLabel || "Player ID"),
    playerIdHint: String(data.playerIdHint || ""), instructions: String(data.instructions || ""),
    active: data.active === true, sortOrder: Number(data.sortOrder ?? 0),
  };
}
function mapPack({ id, data = {} }) {
  return {
    id, gameId: String(data.gameId || ""), name: String(data.name || ""),
    description: String(data.description || ""), price: Number(data.price || 0),
    currency: String(data.currency || "NGN"), active: data.active === true,
    sortOrder: Number(data.sortOrder ?? 0),
  };
}

export function createGamePaginationRouter({
  readCollectionPage, readServiceCataloguePage = readCollectionPage, readDocument, requireFirebaseAuth, requireAdmin, recordReadAccess, cursorSecret,
  gamePageSize = GAME_PAGE_SIZE, packPageSize = PACK_PAGE_SIZE, adminPageSize = ADMIN_PAGE_SIZE,
}) {
  if (typeof readCollectionPage !== "function" || typeof readDocument !== "function"
    || !requireFirebaseAuth || !requireAdmin || typeof recordReadAccess !== "function") {
    throw new TypeError("Paginated game catalogue readers and administrator middleware are required.");
  }
  if (![gamePageSize, packPageSize, adminPageSize].every((n) => Number.isInteger(n) && n >= 1 && n <= 100)) {
    throw new TypeError("Game catalogue page sizes must be between 1 and 100.");
  }
  const codec = typeof cursorSecret === "string" && Buffer.byteLength(cursorSecret, "utf8") >= 32
    ? createDataPlanCursorCodec({ secret: cursorSecret }) : null;
  const router = express.Router();
  const auditGamesRead = createAdminReadAccessMiddleware({ recordReadAccess, action: "admin_games_page" });
  const auditGamePacksRead = createAdminReadAccessMiddleware({ recordReadAccess, action: "admin_game_packs_page" });

  async function page(req, res, { collection, scope, filters, orderBy, limit, mapper, extraScope, admin = false }) {
    if (!codec) return res.status(503).json({ error: "Game catalogue pagination is not configured." });
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    let startAfter = [];
    if (token) {
      const decoded = codec.decode(token, scope);
      if (!decoded.ok) return res.status(400).json({ error: "The page cursor is invalid, expired or belongs to another catalogue. Reload the list." });
      startAfter = decoded.values;
    }
    try {
      const result = await readCollectionPage(collection, { filters, orderBy, limit, startAfter });
      const records = result.documents.map(mapper).filter((item) => admin || (
        item.name && item.sortOrder >= 0 && Number.isFinite(item.sortOrder)
        && (collection !== "gamePacks" || (item.price > 0 && item.gameId))
      ));
      const nextCursor = result.hasMore && result.nextCursor
        ? codec.encode({ ...scope, values: result.nextCursor }) : null;
      return res.set("Cache-Control", "no-store").json({
        [collection === "games" ? "games" : "packs"]: records,
        hasMore: result.hasMore === true, nextCursor, pageSize: limit,
        ...(extraScope || {}),
      });
    } catch (error) {
      console.error("Game catalogue page read failed:", error?.message || error);
      return res.status(503).json({ error: "Game catalogue records are temporarily unavailable." });
    }
  }

  router.get("/games/page", async (req, res) => {
    try {
      const service = await inspectServiceAvailability(readServiceCataloguePage, "Games");
      if (service.inconsistent) return res.status(503).json({ error: "Games availability is temporarily unavailable." });
      if (!service.active) return res.status(404).json({ error: "Games are currently unavailable." });
      return page(req, res, {
        collection: "games", scope: GAME_SCOPES.customerGames,
        filters: [["active", "==", true]],
        orderBy: [{ field: "sortOrder", direction: "asc" }, { field: "name", direction: "asc" }, { field: "__name__", direction: "asc" }],
        limit: gamePageSize, mapper: mapGame,
      });
    } catch (error) {
      console.error("Games service availability read failed:", error?.message || error);
      return res.status(503).json({ error: "Games are temporarily unavailable." });
    }
  });

  router.get("/game-packs/page", async (req, res) => {
    const gameId = String(req.query.gameId || "").trim();
    if (!gameId || gameId.length > 128 || !validDocumentId(gameId)) {
      return res.status(400).json({ error: "A valid gameId is required." });
    }
    if (!codec) return res.status(503).json({ error: "Game catalogue pagination is not configured." });
    const token = req.query.cursor === undefined ? "" : String(req.query.cursor);
    if (token) {
      const decoded = codec.decode(token, { networkId: gameId, category: "game_packs" });
      if (!decoded.ok) {
        return res.status(400).json({ error: "The page cursor is invalid, expired or belongs to another catalogue. Reload the list." });
      }
    }
    try {
      const service = await inspectServiceAvailability(readServiceCataloguePage, "Games");
      if (service.inconsistent) return res.status(503).json({ error: "Games availability is temporarily unavailable." });
      if (!service.active) return res.status(404).json({ error: "Games are currently unavailable." });
      // A pack is customer-visible only while its parent game is active.
      // The admin catalogue may retain active packs while a game is paused,
      // so enforce parent availability at the public read boundary.
      const game = await readDocument("games/" + gameId);
      if (!game || game.data?.active !== true) {
        return res.status(404).json({ error: "The selected game is unavailable." });
      }
      return page(req, res, {
        collection: "gamePacks", scope: { networkId: gameId, category: "game_packs" },
        filters: [["gameId", "==", gameId], ["active", "==", true]],
        orderBy: [
          { field: "sortOrder", direction: "asc" }, { field: "price", direction: "asc" },
          { field: "name", direction: "asc" }, { field: "__name__", direction: "asc" },
        ],
        limit: packPageSize, mapper: mapPack,
      });
    } catch (error) {
      console.error("Game parent availability read failed:", error?.message || error);
      return res.status(503).json({ error: "Game packs are temporarily unavailable." });
    }
  });

  router.get("/admin/games/page", requireFirebaseAuth, requireAdmin, auditGamesRead, (req, res) => page(req, res, {
    collection: "games", scope: GAME_SCOPES.adminGames, filters: [],
    orderBy: [{ field: "__name__", direction: "asc" }],
    limit: adminPageSize, mapper: mapGame, admin: true,
  }));

  router.get("/admin/game-packs/page", requireFirebaseAuth, requireAdmin, auditGamePacksRead, (req, res) => page(req, res, {
    collection: "gamePacks", scope: GAME_SCOPES.adminPacks, filters: [],
    orderBy: [{ field: "__name__", direction: "asc" }],
    limit: adminPageSize, mapper: mapPack, admin: true,
  }));

  return router;
}
