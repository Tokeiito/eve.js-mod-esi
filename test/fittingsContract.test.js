/**
 * `GET /characters/{character_id}/fittings/` against CCP's pinned spec, and
 * the non-writing door to the `savedFittings` table.
 *
 * Run with:  node --test "test/**\/*.test.js"   (or RunTests.bat)
 *
 * Three things here no schema check would catch.
 *
 * `flag` is a string out of a closed enum of its own (43 values), not the
 * assets enum and not a number. eve.js stores the client's `invFlags` integer,
 * so every item is a lookup through `lib/locationFlags.js` on the `fitting`
 * surface, and a flag the enum does not publish is a refusal rather than a
 * value a strict client rejects.
 *
 * The read must not write. eve.js's own `getOwnerFittings` begins with
 * `ensureStoreInitialized`, which rewrites the whole table on its first call
 * in a process and migrates legacy fittings out of the character records. The
 * route reads the table through the read-only handle, so the fixture's store
 * has no write path at all.
 *
 * The body is what the client's fitting window shows. eve.js drops a stored
 * record or entry its reader cannot normalise, in every read path; this
 * replica drops the same ones (D48), and the fixture carries one of each.
 *
 * There is no corporation twin. CCP's `2020-01-01` document publishes no
 * `/corporations/{corporation_id}/fittings` operation, and one test asserts
 * that, so a re-pin that adds it fails here rather than going unnoticed.
 */

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const {
  assertBody,
  assertRouteMatchesSpec,
  describeOperation,
} = require(path.join(__dirname, "../contract/spec"));
const spec = require(path.join(__dirname, "../contract/openapi.json"));
const wire = require(path.join(__dirname, "../contract/wire"));
const { createRouter, dispatchRequest } = require(path.join(__dirname, "../lib/router"));
const { serializeBody } = require(path.join(__dirname, "../lib/serialize"));
const {
  MAX_FITTING_DESCRIPTION_LENGTH,
  MAX_FITTING_NAME_LENGTH,
  SAVED_FITTINGS_TABLE,
  createFittingStore,
} = require(path.join(__dirname, "../lib/fittingStore"));
const {
  CHARACTER_FITTINGS_OPERATION_ID,
  CHARACTER_FITTINGS_PATH,
  CHARACTER_FITTINGS_SCOPE,
  buildCharacterFittings,
  createCharacterFittingsRoute,
} = require(path.join(__dirname, "../routes/fittings"));

// CCP's own example CharacterID, and a second value nobody could mistake for real.
const OWNER = 90000001;
const OTHER_OWNER = 90000002;

// SDE type ids: a frigate hull and a few modules. Protocol, not anybody's data.
const SHIP = 587;
const MODULE = 2881;
const DRONE = 2486;

/**
 * The stored shape `_secondary/fitting/fittingStore.js` writes: a root with a
 * `_meta` record and an `owners` map keyed by owner id, each owner holding a
 * `fittings` map keyed by fitting id.
 */
const ROOT = {
  _meta: { version: 1, nextFittingID: 40 },
  owners: {
    [OWNER]: {
      ownerID: OWNER,
      scope: "character",
      fittings: {
        // Stored out of order on purpose: the body is ascending fitting_id.
        31: {
          fittingID: 31, ownerID: OWNER, shipTypeID: SHIP,
          name: "Second", description: "",
          fitData: [[MODULE, 27, 1]],
          savedDate: "134000000000000000",
        },
        30: {
          fittingID: 30, ownerID: OWNER, shipTypeID: SHIP,
          name: "First", description: "every family",
          fitData: [
            [MODULE, 11, 1], // LoSlot0
            [MODULE, 21, 1], // MedSlot2
            [MODULE, 34, 1], // HiSlot7
            [MODULE, 92, 1], // RigSlot0
            [MODULE, 128, 1], // SubSystemSlot3
            [MODULE, 164, 1], // ServiceSlot0
            [MODULE, 5, 200], // Cargo
            [DRONE, 87, 5], // DroneBay
            [DRONE, 158, 3], // FighterBay
          ],
          savedDate: "134000000000000000",
        },
      },
    },
    [OTHER_OWNER]: {
      ownerID: OTHER_OWNER,
      scope: "character",
      fittings: {
        35: {
          fittingID: 35, ownerID: OTHER_OWNER, shipTypeID: SHIP,
          name: "Not yours", description: "",
          fitData: [[MODULE, 11, 1]],
        },
      },
    },
  },
};

/** A store over `root`, refusing any read but the one the route makes. */
function deps(root = ROOT) {
  return {
    fittings: createFittingStore({
      readTable: (table, key) => {
        if (table !== SAVED_FITTINGS_TABLE || key !== "/") throw new Error(`fixture: no ${table}.${key}`);
        return root;
      },
    }),
  };
}

/** One owner's stored fittings, as the root carrying them. */
const rootWith = (fittings, ownerId = OWNER) => ({
  _meta: { version: 1, nextFittingID: 100 },
  owners: { [ownerId]: { ownerID: ownerId, scope: "character", fittings } },
});

const fittings = (root, characterId = OWNER) =>
  buildCharacterFittings({ credential: { characterId } }, deps(root));

const onTheWire = (root) => JSON.parse(serializeBody(fittings(root), "app").toString("utf8"));

// The document

test("the descriptor agrees with the pinned spec", () => {
  const contract = assertRouteMatchesSpec(createCharacterFittingsRoute(deps()));
  assert.equal(contract.operationId, CHARACTER_FITTINGS_OPERATION_ID);
  assert.deepEqual(contract.scopes, [CHARACTER_FITTINGS_SCOPE]);
  assert.equal(contract.cacheAgeSeconds, 300);
  assert.equal(contract.rateLimit.group, "fitting");
  assert.equal(contract.rateLimit.maxTokens, 150);
});

test("the operation declares no page parameter, which is why it does not paginate", () => {
  const contract = describeOperation("get", CHARACTER_FITTINGS_PATH);
  assert.equal(contract.queryParameters.page, undefined);
  assert.equal(createCharacterFittingsRoute(deps()).pageSize, undefined);
});

test("the pinned document publishes no corporation fittings operation, so none is served", () => {
  const paths = Object.keys(spec.paths).filter((p) => /fittings/.test(p));
  assert.deepEqual(paths.sort(), [
    "/characters/{character_id}/fittings",
    "/characters/{character_id}/fittings/{fitting_id}",
  ]);
  assert.throws(() => describeOperation("get", "/corporations/{corporation_id}/fittings"));
});

test("the route is gated on the caller being the character in the path", () => {
  // No `subject` declared: the router's default, SUBJECT.CALLER, is the check.
  assert.equal(createCharacterFittingsRoute(deps()).subject, undefined);
});

// The body

test("the list satisfies the spec and is in the schema's key order", () => {
  const body = fittings();

  assertBody(onTheWire(), describeOperation("get", CHARACTER_FITTINGS_PATH));
  assert.deepEqual(Object.keys(body[0]), [
    "description",
    "fitting_id",
    "items",
    "name",
    "ship_type_id",
  ]);
  assert.deepEqual(Object.keys(body[0].items[0]), ["flag", "quantity", "type_id"]);
});

test("the wire bytes are alphabetical at both levels", () => {
  const bytes = serializeBody(fittings(rootWith({
    7: { fittingID: 7, ownerID: OWNER, shipTypeID: SHIP, name: "A", description: "B", fitData: [[MODULE, 11, 1]] },
  })), "app").toString("utf8");

  assert.equal(
    bytes,
    `[{"description":"B","fitting_id":7,"items":[{"flag":"LoSlot0","quantity":1,"type_id":${MODULE}}],`
      + `"name":"A","ship_type_id":${SHIP}}]`,
  );
});

test("only this owner's fittings are listed, in ascending fitting_id", () => {
  const ids = fittings().map((row) => row.fitting_id);
  assert.deepEqual(ids, [30, 31]);
  assert.ok(!ids.includes(35), "another character's fitting reached this pilot's list");
});

test("every flag eve.js can store goes out under the name the fitting enum publishes", () => {
  const first = fittings().find((row) => row.fitting_id === 30);
  assert.deepEqual(first.items.map((item) => item.flag), [
    "LoSlot0",
    "MedSlot2",
    "HiSlot7",
    "RigSlot0",
    "SubSystemSlot3",
    "ServiceSlot0",
    "Cargo",
    "DroneBay",
    "FighterBay",
  ]);
});

test("items keep eve.js's stored order and quantities", () => {
  const first = fittings().find((row) => row.fitting_id === 30);
  assert.deepEqual(first.items.slice(6), [
    { flag: "Cargo", quantity: 200, type_id: MODULE },
    { flag: "DroneBay", quantity: 5, type_id: DRONE },
    { flag: "FighterBay", quantity: 3, type_id: DRONE },
  ]);
});

test("an owner with no fittings gets an empty list", () => {
  const body = fittings(ROOT, 90000009);
  assert.deepEqual(body, []);
  assertBody(body, describeOperation("get", CHARACTER_FITTINGS_PATH));
});

test("a table nobody has written yet is an empty list, not an error", () => {
  // The root a fresh server holds before any client opened its fitting window:
  // eve.js's own reader defaults it the same way.
  assert.deepEqual(fittings({}), []);
  assert.deepEqual(fittings({ _meta: { version: 1, nextFittingID: 1 }, owners: {} }), []);
});

// What eve.js's reader drops, and so the client never sees

test("a record eve.js cannot normalise is dropped, as the client's fitting window drops it", () => {
  const body = fittings(rootWith({
    1: { fittingID: 1, ownerID: OWNER, shipTypeID: SHIP, name: "kept", description: "", fitData: [[MODULE, 11, 1]] },
    2: { fittingID: 2, ownerID: OWNER, shipTypeID: SHIP, name: "no items", description: "", fitData: [] },
    3: { fittingID: 3, ownerID: OWNER, shipTypeID: 0, name: "no hull", description: "", fitData: [[MODULE, 11, 1]] },
    4: { fittingID: 4, ownerID: OWNER, shipTypeID: SHIP, name: "   ", description: "", fitData: [[MODULE, 11, 1]] },
  }));
  assert.deepEqual(body.map((row) => row.fitting_id), [1]);
});

test("an entry eve.js cannot normalise is dropped, and the fitting kept", () => {
  const [row] = fittings(rootWith({
    1: {
      fittingID: 1, ownerID: OWNER, shipTypeID: SHIP, name: "x", description: "",
      fitData: [[MODULE, 11, 1], [MODULE, 0, 1], [0, 12, 1], [MODULE, 13, 0], "junk"],
    },
  }));
  assert.deepEqual(row.items, [{ flag: "LoSlot0", quantity: 1, type_id: MODULE }]);
});

test("name and description are clipped and defaulted exactly as eve.js's reader does", () => {
  const [row] = fittings(rootWith({
    1: {
      fittingID: 1, ownerID: OWNER, shipTypeID: SHIP,
      name: `  ${"n".repeat(MAX_FITTING_NAME_LENGTH + 10)}  `,
      description: null,
      fitData: [[MODULE, 11, 1]],
    },
    2: {
      fittingID: 2, ownerID: OWNER, shipTypeID: SHIP, name: "d",
      description: "d".repeat(MAX_FITTING_DESCRIPTION_LENGTH + 10),
      fitData: [[MODULE, 11, 1]],
    },
  }));
  assert.equal(row.name, "n".repeat(MAX_FITTING_NAME_LENGTH));
  assert.equal(row.description, "", "description is required, and eve.js reads an absent one as empty");

  const second = fittings(rootWith({
    2: {
      fittingID: 2, ownerID: OWNER, shipTypeID: SHIP, name: "d",
      description: "d".repeat(MAX_FITTING_DESCRIPTION_LENGTH + 10),
      fitData: [[MODULE, 11, 1]],
    },
  }))[0];
  assert.equal(second.description.length, MAX_FITTING_DESCRIPTION_LENGTH);
});

test("a record carrying no fittingID of its own is dropped, as the client's reader drops it", () => {
  // `getOwnerFittingsResponse`, which `charFittingMgr` answers the client with,
  // takes the id off the record and never off the map key.
  const body = fittings(rootWith({
    12: { ownerID: OWNER, shipTypeID: SHIP, name: "keyed", description: "", fitData: [[MODULE, 11, 1]] },
    13: { fittingID: 13, ownerID: OWNER, shipTypeID: SHIP, name: "kept", description: "", fitData: [[MODULE, 11, 1]] },
  }));
  assert.deepEqual(body.map((row) => row.fitting_id), [13]);
});

// The read that must not write

test("the store is handed no write path at all", () => {
  const store = deps().fittings;
  for (const [name, value] of Object.entries(store)) {
    if (typeof value !== "function") continue;
    assert.ok(
      !/^(write|persist|set|save|ensure|initialize|seed|migrate|delete|update)/i.test(name),
      `lib/fittingStore.js exposes ${name}, which reads like a write`,
    );
  }
});

test("the stored root is not mutated by a read", () => {
  const root = rootWith({
    1: { fittingID: 1, ownerID: OWNER, shipTypeID: SHIP, name: "  spaced  ", description: null, fitData: [[MODULE, 11, 1], [MODULE, 0, 1]] },
  });
  const before = JSON.stringify(root);
  fittings(root);
  assert.equal(JSON.stringify(root), before);
});

// Refusals

test("a flag the fitting enum does not publish is refused, not sent", () => {
  // 95 is RigSlot3: eve.js's save path admits 92-99, CCP's enum stops at
  // RigSlot2. Sending it would be a value a strict client rejects.
  assert.throws(
    () => fittings(rootWith({
      1: { fittingID: 1, ownerID: OWNER, shipTypeID: SHIP, name: "x", description: "", fitData: [[MODULE, 95, 1]] },
    })),
    /fitting enum does not publish it/,
  );
  // 4 is Hangar: a place an item sits, not a place in a fit.
  assert.throws(
    () => fittings(rootWith({
      1: { fittingID: 1, ownerID: OWNER, shipTypeID: SHIP, name: "x", description: "", fitData: [[MODULE, 4, 1]] },
    })),
    /fitting enum does not publish it/,
  );
});

test("a flag nothing names is refused with its id", () => {
  assert.throws(
    () => fittings(rootWith({
      1: { fittingID: 1, ownerID: OWNER, shipTypeID: SHIP, name: "x", description: "", fitData: [[MODULE, 999, 1]] },
    })),
    /fitting 1 carries .*flagID 999/,
  );
});

test("a table this build cannot read is a refusal, not an empty list", () => {
  const store = createFittingStore({
    readTable: () => { throw new Error("ESI mod: the game store has no readable \"savedFittings./\""); },
  });
  assert.throws(
    () => buildCharacterFittings({ credential: { characterId: OWNER } }, { fittings: store }),
    /savedFittings/,
  );
});

test("the handler refuses to run without a verified credential", () => {
  assert.throws(() => buildCharacterFittings({}, deps()), /no verified credential/);
});

test("the handler refuses to run without a store", () => {
  assert.throws(
    () => buildCharacterFittings({ credential: { characterId: OWNER } }, {}),
    /no fitting store/,
  );
});

// Through the router

function request(characterId, { scopes = [CHARACTER_FITTINGS_SCOPE], pathId = OWNER } = {}) {
  return {
    method: "GET",
    pathname: `/latest/characters/${pathId}/fittings/`,
    headers: {},
    query: {},
    credential: {
      presented: true,
      claims: Object.freeze({ characterId, scopes: Object.freeze([...scopes]) }),
      refusal: null,
    },
  };
}

test("a token for this character is answered through the router", async () => {
  const router = createRouter([createCharacterFittingsRoute(deps())]);
  const result = await dispatchRequest(router, request(OWNER), {});

  assert.equal(result.status, 200);
  assert.deepEqual(result.body.map((row) => row.fitting_id), [30, 31]);
});

test("a token for another character is the application's 403", async () => {
  const router = createRouter([createCharacterFittingsRoute(deps())]);
  const result = await dispatchRequest(router, request(OTHER_OWNER), {});

  assert.equal(result.status, wire.CHARACTER_MISMATCH.status);
  assert.deepEqual(result.body, { error: wire.CHARACTER_MISMATCH.body });
});

test("a token without the fittings scope is refused before the handler runs", async () => {
  const router = createRouter([createCharacterFittingsRoute(deps())]);
  const result = await dispatchRequest(
    router,
    request(OWNER, { scopes: ["esi-assets.read_assets.v1"] }),
    {},
  );

  assert.equal(result.status, wire.SCOPE_REFUSAL.status);
});
