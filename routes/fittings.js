/**
 * `GET /characters/{character_id}/fittings/`: a pilot's saved fits.
 *
 * Read-only. CCP's `2020-01-01` document also publishes
 * `POST /characters/{id}/fittings/` and `DELETE .../{fitting_id}/` under the
 * write scope; neither is served. It publishes no corporation twin at all:
 * there is no `/corporations/{corporation_id}/fittings` operation to replicate,
 * although eve.js stores corporation and alliance fittings in the same table
 * (D48). `test/fittingsContract.test.js` asserts that absence against the
 * document.
 *
 * `lib/fittingStore.js` is the read, through the read-only handle, because
 * every reader in upstream's `_secondary/fitting/fittingStore.js` writes the
 * table on its first call in a process. It reproduces upstream's read-side
 * normalisation, so the body lists what the client's fitting window lists.
 *
 * `flag` is its own closed enum of 43 strings, not a `location_flag` (no
 * `Hangar`, the eight `ServiceSlot`s, three rig slots, four subsystem slots,
 * and `Invalid`). `lib/locationFlags.js` `FITTING` is the surface. A flag it
 * cannot name answers a logged `500` naming the fitting and the flag, for the
 * reason `routes/assets.js` gives: an item quietly missing from a fit is a fit
 * a planning tool buys the wrong modules for. eve.js's own save path admits
 * `RigSlot3` to `7` and `SubSystemSlot4` to `7`, which CCP's enum does not
 * publish, so those are the reachable refusals.
 *
 * `quantity` is passed through as stored, a count. eve.js refuses a `0` and
 * admits a negative; the document publishes no minimum, so neither is
 * second-guessed here.
 */

"use strict";

const { locationFlagFor, FITTING } = require("../lib/locationFlags");
const { projection } = require("../lib/serialize");
const { CHARACTER_ID_PARAM } = require("./characters");
const { callerCharacterId, unreadable } = require("./assets");

// The route

/** Canonical: no version prefix, no trailing slash. */
const CHARACTER_FITTINGS_PATH = "/characters/:character_id/fittings";

/** `x-cache-age` in the pinned spec. `assertRouteMatchesSpec` holds this to it. */
const CHARACTER_FITTINGS_CACHE_TTL_SECONDS = 300;

/** The scope CCP publishes for this operation. */
const CHARACTER_FITTINGS_SCOPE = "esi-fittings.read_fittings.v1";

/** 150 tokens per 15 minutes, the bucket the document names `fitting`. */
const CHARACTER_FITTINGS_RATE_LIMIT_GROUP = "fitting";

/** One legal producer for a scoped route that sends JSON. See `assertScope`. */
const PRODUCER = "app";

/** CCP's own operationId, which is also this route's `name` and its log line. */
const CHARACTER_FITTINGS_OPERATION_ID = "GetCharactersCharacterIdFittings";

// Reading the game

/** `deps.fittings`, the store, or a throw naming what is missing. */
function readStore(deps) {
  const store = deps && typeof deps === "object" ? deps.fittings : null;
  if (store === null || typeof store !== "object" || typeof store.fittingsOf !== "function") {
    throw new Error(
      `ESI mod: ${CHARACTER_FITTINGS_OPERATION_ID} ran with no fitting store. loader.js builds `
        + "one with lib/fittingStore.js createFittingStore() and hands it to the factory as "
        + "`fittings`.",
    );
  }
  return store;
}

// The body

/** One item, in the schema's declaration order, which is alphabetical. */
const projectFittingItem = projection(`${CHARACTER_FITTINGS_OPERATION_ID}Item`, {
  flag: (item) => item.flag,
  quantity: (item) => item.quantity,
  type_id: (item) => item.typeId,
});

/**
 * One fitting, alphabetical. All five fields are required, so nothing is
 * optional: `lib/fittingStore.js` drops a record that could not fill one, as
 * upstream's reader does, and defaults an absent description to `""` as it
 * does.
 */
const projectFitting = projection(CHARACTER_FITTINGS_OPERATION_ID, {
  description: (row) => row.description,
  fitting_id: (row) => row.fittingId,
  items: (row) => row.items.map((item) => projectFittingItem(item)),
  name: (row) => row.name,
  ship_type_id: (row) => row.shipTypeId,
});

/** `GET /characters/{character_id}/fittings/`. */
function buildCharacterFittings(params, deps) {
  const ownerId = callerCharacterId(params);
  const store = readStore(deps);

  return store.fittingsOf(ownerId).map((fitting) => projectFitting({
    ...fitting,
    items: fitting.items.map((item) => {
      let flag;
      try {
        flag = locationFlagFor(item.flagId, FITTING);
      } catch (err) {
        throw unreadable(
          CHARACTER_FITTINGS_OPERATION_ID,
          ownerId,
          `fitting ${fitting.fittingId} carries ${err.message.replace(/^ESI mod: /, "")}`,
        );
      }
      return { flag, quantity: item.quantity, typeId: item.typeId };
    }),
  }));
}

// The route descriptor

/**
 * No `subject`: keyed by `:character_id` only, so the router's default
 * (`SUBJECT.CALLER`, the token's subject must be the character in the path) is
 * the check. No `pageSize`: the document declares no `page`. No
 * `localizedBody`: the names in the body are the pilot's own text.
 */
function createCharacterFittingsRoute(deps) {
  return {
    method: "GET",
    path: CHARACTER_FITTINGS_PATH,
    name: CHARACTER_FITTINGS_OPERATION_ID,
    handler: (params) => buildCharacterFittings(params, deps),
    producer: PRODUCER,
    scope: CHARACTER_FITTINGS_SCOPE,
    cacheTtl: CHARACTER_FITTINGS_CACHE_TTL_SECONDS,
    rateLimitGroup: CHARACTER_FITTINGS_RATE_LIMIT_GROUP,
  };
}

module.exports = Object.freeze({
  CHARACTER_FITTINGS_CACHE_TTL_SECONDS,
  CHARACTER_FITTINGS_OPERATION_ID,
  CHARACTER_FITTINGS_PATH,
  CHARACTER_FITTINGS_RATE_LIMIT_GROUP,
  CHARACTER_FITTINGS_SCOPE,
  CHARACTER_ID_PARAM,
  PRODUCER,
  buildCharacterFittings,
  createCharacterFittingsRoute,
  projectFitting,
  projectFittingItem,
  readStore,
});
