/**
 * eve.js-mod-esi: saved fittings, read-only.
 *
 * `_secondary/fitting/fittingStore.js` owns the `savedFittings` table. Its
 * root is `{ _meta, owners }`, and `owners` maps an owner id (a character, a
 * corporation, an alliance, or the community-fittings corporation) to
 * `{ ownerID, scope, fittings }`, where `fittings` maps a fitting id to
 * `{ fittingID, ownerID, shipTypeID, name, description, fitData, savedDate }`
 * and `fitData` is `[[typeID, flagID, quantity], ...]`. The shared schema,
 * `gameStore/shared-schema/fittingSchema.js`, keys the owner rows
 * `owners<US>ownerID`; through the table handle that is `owners[ownerID]`.
 *
 * Why not upstream's `getOwnerFittings`: it is a read that writes, the shape
 * `lib/assetStore.js` refuses for `itemStore`. Every reader in that module goes
 * through `ensureStoreInitialized`, which on its first call in a process
 * writes the whole root back with `{ force: true }` and runs
 * `migrateLegacyCharacterFittings`, which moves fittings out of the character
 * records and persists them. A `GET` built on it would migrate a pilot's
 * fittings because somebody polled an API. The table is read through the
 * ownership-guarded handle that cannot write it, as `lib/industryStore.js`
 * reads `industryJobs`, and the module is not required at all (it pulls in
 * corporation authority, character state and the type registry).
 *
 * That means reproducing upstream's read-side normalisation,
 * `normalizeStoredFittingRecord` and `normalizeStoredFitData`, because those
 * decide what the client's fitting window shows (D48):
 *
 *   a fitting      dropped without a positive fitting id, owner id and ship
 *                  type, a non-blank name, and at least one surviving entry;
 *                  the fitting id is the record's own `fittingID`, never its
 *                  map key, because `getOwnerFittingsResponse` (what
 *                  `charFittingMgr` answers the client) reads it that way
 *   name           trimmed, then clipped to `MAX_FITTING_NAME_LENGTH`
 *   description    an absent one is `""`, then clipped to
 *                  `MAX_FITTING_DESCRIPTION_LENGTH`; not trimmed
 *   an entry       dropped unless it is a tuple with a positive type id, a
 *                  positive flag id and a non-zero quantity
 *
 * Upstream's `toInt` truncates toward zero and answers its fallback for
 * anything that is not finite, which `toInt` below reproduces.
 *
 * One divergence, in the direction of not writing: a fitting that still sits
 * only in a character record's legacy `savedFittings` map, on a server whose
 * fitting store has not been touched since that install was upgraded, is
 * invisible here until the game first touches its own store and migrates it.
 * Reading the legacy map would be guessing at which ids the migration assigns.
 */

"use strict";

const runtime = require("./runtimeAccess");

/** `_secondary/fitting/fittingStore.js` `SAVED_FITTINGS_TABLE`. */
const SAVED_FITTINGS_TABLE = "savedFittings";

/** `_secondary/fitting/fittingStore.js`, transcribed: the read path clips to these. */
const MAX_FITTING_NAME_LENGTH = 50;
const MAX_FITTING_DESCRIPTION_LENGTH = 500;

/** A read that could not happen, as distinct from an owner with no fittings. */
class FittingDataError extends Error {
  constructor(message) {
    super(message);
    this.name = "FittingDataError";
  }
}

/**
 * Upstream's `common/numbers.js` `toInt(value, fallback)`: `Number()`, then
 * truncation, with the fallback for anything not finite.
 */
function toInt(value, fallback = 0) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.trunc(numeric) : fallback;
}

/** Upstream's `normalizeText`: a string as is, absent as the fallback, else `String()`. */
function normalizeText(value, fallback = "") {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return fallback;
  return String(value);
}

/** `read(table, pointer)` through the repository, or a throw naming the table. */
function readTableFromRepository(repository, table, key) {
  const read = repository && repository.read;
  if (typeof read !== "function") {
    throw new FittingDataError(
      "ESI mod: the game store's table repository exposes no read(). Check "
        + "GAME_MODULES.gameStoreTableRepository against the vendor tree.",
    );
  }

  const result = read.call(repository, table, key);
  if (!result || result.success !== true || !result.data || typeof result.data !== "object") {
    throw new FittingDataError(
      `ESI mod: the game store has no readable "${table}.${key}" `
        + `(${(result && result.errorMsg) || "no answer"}).`,
    );
  }
  return result.data;
}

/** Upstream's `normalizeStoredFitData`, as fresh tuples. */
function normalizeFitData(value) {
  const entries = Array.isArray(value) ? value : [];
  const out = [];
  for (const entry of entries) {
    const tuple = Array.isArray(entry) ? entry : [];
    const typeId = toInt(tuple[0], 0);
    const flagId = toInt(tuple[1], 0);
    const quantity = toInt(tuple[2], 0);
    if (typeId <= 0 || flagId <= 0 || quantity === 0) continue;
    out.push(Object.freeze({ typeId, flagId, quantity }));
  }
  return out;
}

/**
 * Upstream's `normalizeStoredFittingRecord`, the fields this replica sends, or
 * `null` for a record upstream would drop.
 */
function normalizeFitting(raw, { ownerId }) {
  const source = raw !== null && typeof raw === "object" ? raw : {};
  const fittingId = toInt(source.fittingID, 0);
  const shipTypeId = toInt(source.shipTypeID, 0);
  const name = normalizeText(source.name, "").trim().slice(0, MAX_FITTING_NAME_LENGTH);
  const description = normalizeText(source.description, "").slice(0, MAX_FITTING_DESCRIPTION_LENGTH);
  const items = normalizeFitData(source.fitData);

  if (fittingId <= 0 || ownerId <= 0 || shipTypeId <= 0 || !name || items.length === 0) {
    return null;
  }

  return Object.freeze({ fittingId, shipTypeId, name, description, items: Object.freeze(items) });
}

/**
 * The store. `readTable` is injected exactly as the other stores inject theirs,
 * and the default is resolved on first use rather than at construction.
 */
function createFittingStore({ readTable = null } = {}) {
  const read = typeof readTable === "function"
    ? readTable
    : (table, key) => readTableFromRepository(runtime.getReadOnlyTableRepository(), table, key);

  /**
   * One owner's saved fittings, normalised as upstream normalises them.
   *
   * Never memoised: a pilot saves and deletes fits at will. The route's
   * 300-second `x-cache-age` bounds the cost, which is one owner's map.
   *
   * The whole root is read, as upstream's `readStoreRoot` reads it, rather than
   * `/owners/<id>`: an owner with no row is "no fittings", and the root read
   * keeps that distinct from a table this build cannot see, which throws.
   *
   * Ascending fitting id, which is what `getOwnerFittingsResponse` sorts into
   * before the client sees it, and is stable where an object's key order over a
   * table the game rewrites is not.
   */
  function fittingsOf(ownerId) {
    const owner = toInt(ownerId, 0);
    if (!Number.isSafeInteger(owner) || owner <= 0) return [];

    const root = read(SAVED_FITTINGS_TABLE, "/");
    const owners = root.owners !== null && typeof root.owners === "object" ? root.owners : {};
    const record = owners[String(owner)];
    const stored = record !== null && typeof record === "object"
      && record.fittings !== null && typeof record.fittings === "object"
      ? record.fittings
      : {};

    const rows = [];
    for (const raw of Object.values(stored)) {
      const fitting = normalizeFitting(raw, { ownerId: owner });
      if (fitting !== null) rows.push(fitting);
    }

    rows.sort((left, right) => left.fittingId - right.fittingId);
    return rows;
  }

  return Object.freeze({
    FittingDataError,
    fittingsOf,
  });
}

module.exports = Object.freeze({
  FittingDataError,
  MAX_FITTING_DESCRIPTION_LENGTH,
  MAX_FITTING_NAME_LENGTH,
  SAVED_FITTINGS_TABLE,
  createFittingStore,
  normalizeFitData,
  normalizeFitting,
  readTableFromRepository,
  toInt,
});
