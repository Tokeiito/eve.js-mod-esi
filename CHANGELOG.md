# Changelog

## Unreleased

- **Fix: one stray item emptied a pilot's whole asset list.** eve.js can leave a pilot owning an item inside a corporation hangar division, which EVE never allows and the character enums cannot name, so `/characters/{character_id}/assets/` and `/blueprints/` answered `500` for that pilot. Such a row is now left out of the pilot's list and logged with the item, owner and division. Every other unnameable flag is still a `500` (D49).
- **Fix: corporation hangars had no station.** `GET /corporations/{corporation_id}/assets` now lists each office the corporation holds as an asset of its own, as ESI does: type 27, `OfficeFolder` (or `Impounded`), at the station. A hangar item's `location_id` names that office, and its `location_type` is now `item`, so a tool can walk from a corporation blueprint to the station it is in. eve.js keeps offices outside its items table, which is why they were missing (D50).
- **New: `GET /characters/{character_id}/fittings`,** scope `esi-fittings.read_fittings.v1`. A pilot's saved fits, read through the read-only table handle, with each item's `flag` mapped to the fitting enum's name. Read-only and character-only: CCP's `2020-01-01` document publishes no corporation fittings operation (D48).
- **Fix: `/esi <code>` refused every code.** The loader handed the slash command the bind store's `claim` directly, which answers `{ outcome }` where the command reads `{ status }`, so a valid code got "sign-in failed. The server could not complete the request" and nothing was logged. `redeemerForStore` in `lib/slashCommandPatch.js` now translates between the two, and the player gets the right sentence for an unknown, malformed, expired, used or rate-limited code. A redeemer result the command does not recognise is now logged as an error. Affects every build since the sign-in was wired, including 1.0.0.

## 1.0.0

First public release.

- **ESI replica.** 36 operations from CCP's `2020-01-01` document, plus `GET /ping`: status and meta, public entities, static universe, name resolution, markets, industry, and authenticated reads for location, skills, roles, assets, blueprints, industry jobs, orders, contacts, fleets and structures. `POST /ui/autopilot/waypoint` is the one write. The README lists every endpoint.
- **Wire behaviour matched to observation of live ESI:** version prefixes, both error shapes, CORS, cache headers and conditional requests, offset pagination, compatibility date and tenant validation, the error budget and the token bucket.
- **SSO replica on its own listener:** discovery, JWKS, authorize, token, verify and revoke. Sign-in is proved by an in-game bind code, `/esi <code>`. Refresh grants are kept as hashes.
- **EveJS Launcher package.** `EveJS-ESI-<version>.zip` installs as `mods/esiApi`, starts disabled, has a settings form, and can update from GitHub releases on native installs (D47).
- **Configuration layers,** lowest first: defaults, `settings.json`, `.env.txt`, `.env`, real environment. `settings.json` can set only the fields on the form. Either listener can be off independently. A port eve.js itself uses is refused.
- **No runtime dependencies.** No eve.js file is modified.

An install with no port or issuer set listens on loopback by default: ESI on `127.0.0.1:26005`, and SSO on `127.0.0.1:26006` with the issuer `http://localhost:26006`. To keep a listener off, set its key and leave it blank.
