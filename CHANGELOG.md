# Changelog

All notable changes to the Orimora application are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
the project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Pre-1.0.0 releases are tracked as `0.1.0-beta.N` — minor-version bumps land
once we exit the pre-release window.

> Note: this Changelog covers only the SvelteKit application. The Obsidian
> sync plugin lives in `obsidian/` and ships with its own `obsidian/CHANGELOG.md`
> (version range `1.x.y`, unrelated to the app's `0.1.0-beta.N` line).

---

## [0.1.0-beta.43](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.42...v0.1.0-beta.43) (2026-12-28)


### Fixed

* **editor:** stop undo and redo from dispatching a stale transaction ([0272ee6](https://github.com/Orimora-app/orimora/commit/0272ee620168dcaac9c913280f1db528a4c88e76))

## [0.1.0-beta.42](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.41...v0.1.0-beta.42) (2026-12-28)


### Fixed

* **maintenance:** name the confirmation "Still current" ([eaae8b1](https://github.com/Orimora-app/orimora/commit/eaae8b1973cdac3f6940e6f90c133da202ce97fb))

## [0.1.0-beta.41](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.40...v0.1.0-beta.41) (2026-12-26)


### Added

* **maintenance:** add the maintenance overview to the main navigation ([6e1d851](https://github.com/Orimora-app/orimora/commit/6e1d85113aea71fb899daab5edda62af180f49a3))
* **maintenance:** report the maintenance state through REST, MCP and export ([8acce4b](https://github.com/Orimora-app/orimora/commit/8acce4b4e0ec96b2805ff1aa83f3c7b36de26d25))
* **maintenance:** show the maintenance value of each group ([073caaf](https://github.com/Orimora-app/orimora/commit/073caaf15a502791928d81126d950e5b9cb56401))

## [0.1.0-beta.40](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.39...v0.1.0-beta.40) (2026-12-25)


### Added

* **gamification:** no points for required reading, one hidden badge instead ([bd3a9f0](https://github.com/Orimora-app/orimora/commit/bd3a9f0850b53f415dc23c43c3f1ae635f134255))
* **maintenance:** base the Kaizen score on the maintenance state ([e893a56](https://github.com/Orimora-app/orimora/commit/e893a56ae01122138362041bddd4806e86e74b7f))
* **maintenance:** confirm a document as still correct without changing it ([8df8f04](https://github.com/Orimora-app/orimora/commit/8df8f04ea26b0a632fbeeaf681dddaa6cbdbc0de))
* **maintenance:** keep a verified date per document and rate its maintenance state ([8299df8](https://github.com/Orimora-app/orimora/commit/8299df8d3ccb53474b390585fb9c317d9409ec4b))
* **maintenance:** let a team set its maintenance horizon ([8b5d1ac](https://github.com/Orimora-app/orimora/commit/8b5d1ac2bf1a86c93d9d73c4fca16c6450c57bad))
* **maintenance:** show the maintenance state at the document ([bc40c9e](https://github.com/Orimora-app/orimora/commit/bc40c9e0ab3cb52ee281b41d1caabce3c049f8b4))
* **maintenance:** show the maintenance values of the team and its collections ([218fba6](https://github.com/Orimora-app/orimora/commit/218fba639f85e566f06f9b370e5aad5903f295c0))
* **maintenance:** take a collection out of the maintenance rating ([08e7ab9](https://github.com/Orimora-app/orimora/commit/08e7ab90e4d056cc816b402e3e4cd953a5adb6a9))


### Fixed

* **sidebar:** give document titles the row's width ([f3458e2](https://github.com/Orimora-app/orimora/commit/f3458e2c5a84c405a21473c4b24b59283405ab11))

## [0.1.0-beta.39](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.38...v0.1.0-beta.39) (2026-12-25)


### Added

* **audit:** count audit events that could not be written and show them to admins ([fab8b48](https://github.com/Orimora-app/orimora/commit/fab8b4885dc41c04c502f236da5d3e52ab795848))


### Fixed

* **audit:** an audit failure no longer undoes a backup key, off-site target or token grant ([0084810](https://github.com/Orimora-app/orimora/commit/0084810890af68b19a79a60aff276deb2e2b7f53))
* **audit:** close the gaps the review found in the audit failure count ([dc652b6](https://github.com/Orimora-app/orimora/commit/dc652b64f3a666fe621f0c7b4f67508410090846))

## [0.1.0-beta.38](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.37...v0.1.0-beta.38) (2026-12-25)


### Added

* **api:** audit document writes made through the REST API ([37abec9](https://github.com/Orimora-app/orimora/commit/37abec9eaa9bc043ac178998671f8110d0296e25))
* **docs:** the docs take the paper and ink of the website ([64d03e5](https://github.com/Orimora-app/orimora/commit/64d03e54db29b527f25e8afbe39d1acd687f4d3c))
* **docs:** the heading link copies its address on click ([83fbd4e](https://github.com/Orimora-app/orimora/commit/83fbd4ee1dc8aa986e7ccd576e7ba117ed5d975b))
* **history:** record the credential and every author of a change ([226e71b](https://github.com/Orimora-app/orimora/commit/226e71b7f875702ec15e2647b7bce07d058dae39))
* **theme:** add the Orimora Blue palette and the Orimora Book font preset ([192a3b5](https://github.com/Orimora-app/orimora/commit/192a3b519ac87b7773ba4bb683f8766ce0595fa7))


### Fixed

* **collab:** keep the state-only safety net and never append the same entry twice ([d507cf7](https://github.com/Orimora-app/orimora/commit/d507cf768d46ca1da33f98ce97dae6975496cade))
* **collab:** keep the text when the history log fails in more ways ([54f4328](https://github.com/Orimora-app/orimora/commit/54f43282d7d748ff49ca08118790efafaa2fe497))
* **collab:** let the port answer with its size error while a history entry is owed ([1543f0c](https://github.com/Orimora-app/orimora/commit/1543f0ce6f2db7beb9bb546371312d64fb3214b5))
* **collab:** no step of the history can cost the text, and none is lost for good ([a1d58f0](https://github.com/Orimora-app/orimora/commit/a1d58f01367c86a224fb302dc37c094ad3e6f10f))
* **collab:** owe a lost history entry to its authors without crediting them twice ([e267c6f](https://github.com/Orimora-app/orimora/commit/e267c6fc6474faa8dd88d44ec90a91427018398f))
* **collab:** write the editor's history entry with the commit ([a5defc3](https://github.com/Orimora-app/orimora/commit/a5defc3cfbb9e3b233b2c3c5175d63dbed809f0b))
* **history:** start a document's history with the body it already has ([8e43ae1](https://github.com/Orimora-app/orimora/commit/8e43ae1deb80b6897fd60328e90becf0b33a21a4))
* **mcp:** name the OAuth client in the audit trail ([99266d2](https://github.com/Orimora-app/orimora/commit/99266d236f5c5d095df2f85c7958ab818daad2ce))
* **ui:** small caps headings stay in the interface font ([4120f66](https://github.com/Orimora-app/orimora/commit/4120f66cb3bdd1adf8d7eb5fba094c2d1ea7cc3b))

## [0.1.0-beta.37](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.36...v0.1.0-beta.37) (2026-12-23)


### Added

* **mcp:** serve protocol revision 2026-07-28 over stdio ([b8d95f9](https://github.com/Orimora-app/orimora/commit/b8d95f95521e02c885352fdcb7929522addc4da4))


### Fixed

* **mcp:** refuse to read or change a document in the trash ([db276ed](https://github.com/Orimora-app/orimora/commit/db276ed1f553042ce17140c02a4bd7a5a8715743))

## [0.1.0-beta.36](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.35...v0.1.0-beta.36) (2026-12-23)


### Fixed

* **docs:** force patched domutils and css-what ([d776b04](https://github.com/Orimora-app/orimora/commit/d776b04ebb25e8130bf42821f31cdbc5f8ceb000))

## [0.1.0-beta.35](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.34...v0.1.0-beta.35) (2026-12-23)


### Fixed

* **docker:** drop the orimora.com defaults for SMTP_FROM and VAPID_SUBJECT ([b71e8eb](https://github.com/Orimora-app/orimora/commit/b71e8ebeef8a0a8df862fc827a8ad8b3403a3894))
* **docs:** ship the favicon the pages link to ([fde32ff](https://github.com/Orimora-app/orimora/commit/fde32ffa9cb795496d2961ef96dc8701338991a4))

## [0.1.0-beta.34](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.33...v0.1.0-beta.34) (2026-12-22)


### Fixed

* **docker:** keep the Trivy cache out of the build context ([17d8761](https://github.com/Orimora-app/orimora/commit/17d8761ccf84535f3d570968a42e2a09471807e6))

## [0.1.0-beta.33](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.32...v0.1.0-beta.33) (2026-12-22)


### Added

* **mcp:** serve protocol revision 2026-07-28 next to the 2025 revisions ([0bdc0bd](https://github.com/Orimora-app/orimora/commit/0bdc0bd2df870ede05451c286d2566ae0d9ff07a))
* **nav:** add a shortcut overview and a documentation link to the user menu ([4f31df0](https://github.com/Orimora-app/orimora/commit/4f31df072a25a048ff47eac62b13b4588ed055d3))
* optionally open the last viewed document on start ([3eceedd](https://github.com/Orimora-app/orimora/commit/3eceedd373f85ba7a5184bbe7a9624aeff48df49))
* **sidebar:** remember which sections and tree nodes are open ([ad20015](https://github.com/Orimora-app/orimora/commit/ad200151c820a395e92e4840533362fae7d2d46e))


### Fixed

* **auth:** ask the authenticator for user verification on passkey sign-in ([ecb4fa5](https://github.com/Orimora-app/orimora/commit/ecb4fa51eefcb7595045009a96d1cfa9ce314a0a))
* **backup:** keep local backups on a volume in the shipped Compose files ([51cff4b](https://github.com/Orimora-app/orimora/commit/51cff4bf685275c9867380b19fd1550369c5ed18))
* **backup:** re-verify before replacing the backup key; check a recovery code ([7a780db](https://github.com/Orimora-app/orimora/commit/7a780db5d7cc7dbd407ab976e4c03eac7da3e320))
* **collections:** detach documents when their collection is deleted (AK-I-1) ([cfdca1c](https://github.com/Orimora-app/orimora/commit/cfdca1c3b6880ef8fe92b24affa83276dd035558))
* **pwa:** ship a PNG apple-touch-icon so iOS shows the app icon ([6f6f300](https://github.com/Orimora-app/orimora/commit/6f6f3000d4b6d48f077744c7c8f380dd06dd723b))
* **security:** passkeys of another hostname no longer lock users out ([c0b34ad](https://github.com/Orimora-app/orimora/commit/c0b34ad8234a2847fe85b23f517a3a84db33d982))
* **security:** re-verify before passkey changes and localise the errors ([3aa78ff](https://github.com/Orimora-app/orimora/commit/3aa78ff84cbdce3f66d26f686cf301238f6f2d55))
* **settings:** show the saved notice for workspace settings ([ecd9716](https://github.com/Orimora-app/orimora/commit/ecd9716c603dde92d43f77daef95e3dbdd71d3d3))
* **sharing:** say that a folder share depends on its creator's access (AK-I-2) ([1cbf9cc](https://github.com/Orimora-app/orimora/commit/1cbf9cc4c41fc3c9a3d87f1633f838d157868c68))

## [0.1.0-beta.32](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.31...v0.1.0-beta.32) (2026-12-11)


### Fixed

* **ci:** match the DCO sign-off address as a fixed string ([48aa754](https://github.com/Orimora-app/orimora/commit/48aa75499ec0116b6e9a44d8a2e949f4d2063813))
* **docker:** upgrade Alpine packages so the release image passes the Trivy gate ([ee5ce81](https://github.com/Orimora-app/orimora/commit/ee5ce81e9825a6bba83f2be30e2117c5f3ad6bde))

## [0.1.0-beta.31](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.30...v0.1.0-beta.31) (2026-12-11)


### Added

* **settings:** set a key's collection access when creating it; re-verify without losing the form ([dfbb26b](https://github.com/Orimora-app/orimora/commit/dfbb26bbb1ddd40a4eeee414aa373d3bd0a3a900))
* **ui:** replace the placeholder icon with the Orimora mark ([f6bb120](https://github.com/Orimora-app/orimora/commit/f6bb12003c6e978cb1882780ebef88111cf92e93))


### Fixed

* **docker:** pin the base image to Alpine 3.24 so the image builds again ([ddacd65](https://github.com/Orimora-app/orimora/commit/ddacd65a23f66271bcbcab34478610a98f796187))
* **security:** an API key reads only what its owner may read ([eebd49d](https://github.com/Orimora-app/orimora/commit/eebd49db1b06553cb9d0dcb4a5952a370690482f))
* **security:** one service for creating, revoking and changing API keys ([cf3e3b3](https://github.com/Orimora-app/orimora/commit/cf3e3b3edbfb13f4f9971f0f802a8007027213da))


### Changed

* **security:** one decision for what an API key may reach ([971d698](https://github.com/Orimora-app/orimora/commit/971d6983c2d7c736395e731099a9b458394b71c1))

## [0.1.0-beta.30](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.29...v0.1.0-beta.30) (2026-11-27)


### Changed

* **ui:** one design token for the 44 px touch target ([140243f](https://github.com/Orimora-app/orimora/commit/140243fd1c4795d49d409dd6c349941db9acdd6f))

## [0.1.0-beta.29](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.28...v0.1.0-beta.29) (2026-11-27)


### ⚠ BREAKING CHANGES

* **editor:** the editor no longer saves its body through `POST /api/documents.update` (the endpoint already ignored it since the previous commit).
* **editor:** `POST /api/documents.update` no longer accepts `content` or `text`; both are dropped. The endpoint is editor-only, external clients use `PATCH /api/v1/documents/{id}`.
* **deps:** prettier-plugin-svelte 4 requires Svelte 5 and drops the `svelteBracketNewLine` and `svelteStrictMode` options (neither was set).
* **deps:** paraglide-js 3 removes `additionalFiles` and `experimentalMiddlewareLocaleSplitting` (neither is used here).
* **deps:** mermaid 12 targets ES2024 (Safari 17.4+) and changes the default look of diagrams.
* **deps:** markdown-it 15 changes link detection defaults and removes `markdown-it/lib/*` imports.
* **deps:** jsdom 31 requires Node.js 22.22.2 or newer (24.15+ on Node 24); the engines field and the README follow.
* **deps:** bullmq 6 rejects legacy repeatable job metadata. A Redis that still holds repeatables created before the job scheduler API must be migrated before the upgrade.
* **deps:** an `sslmode` in DATABASE_URL (or PGSSLMODE) is honoured now. `sslmode=require` fails against a PostgreSQL server without TLS; before, it was ignored.
* **deps:** Node.js 22.17 or newer is required (the image ships Node 24).
* **auth:** MICROSOFT_TENANT_ID, MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET are no longer read, and /auth/microsoft is gone. Configure Entra ID as OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0 with redirect {APP_URL}/auth/oidc/callback.
* **config:** installations that never set ALLOW_REGISTRATION and relied on the previous code default `true` have a closed registration after the update. Set ALLOW_REGISTRATION=true to keep it open.
* **auth:** on an instance without any account, entering an address in the login form no longer creates the first account. Set INITIAL_ADMIN_EMAIL or use scripts/login-link.mjs. ALLOW_REGISTRATION=true does not lift this.
* **api:** `GET /api/v1/me` no longer includes `role`; gate on `capabilities` instead. `POST /api/users.updateRole` is removed; use `POST /api/users.updateSystemGroup`.

### Added

* **admin:** find documents the editor cannot open ([7ee8c70](https://github.com/Orimora-app/orimora/commit/7ee8c70811c9573aad64d533c0a3b03b297bc26f))
* **api:** remove the legacy role field and the users.updateRole forwarder ([fda8d7c](https://github.com/Orimora-app/orimora/commit/fda8d7cfd0595edfc6eab39669698e2df1554afc))
* **attachments:** accept SVG uploads with mandatory server-side sanitisation ([0a3a34c](https://github.com/Orimora-app/orimora/commit/0a3a34c5543113384b45d4be2c3466b1dbb716d1))
* **auth:** bind the first account to the operator ([1bdeab6](https://github.com/Orimora-app/orimora/commit/1bdeab6a1df285d0f1bd245ed9358c0b308cc207))
* **auth:** operator sign-in link for an instance whose mail is down ([ebd0142](https://github.com/Orimora-app/orimora/commit/ebd0142d07f2d2b61d9cc06959b118ccbab7ffa1))
* **auth:** remove the Microsoft sign-in route; Entra ID goes through OIDC ([a72e17a](https://github.com/Orimora-app/orimora/commit/a72e17ac7015ab5207dad00929c44ea92e579353))
* **auth:** sign in by issuer and subject, link by verified email only ([949f0a3](https://github.com/Orimora-app/orimora/commit/949f0a305d1347ed5a3f1e29bf76c7de45e36900))
* **collab:** give each Yjs state a generation and tell the editor ([16a363e](https://github.com/Orimora-app/orimora/commit/16a363e3282e637b35ed84c2e028010c20fd16b3))
* **collab:** store every open document before the server shuts down ([8356687](https://github.com/Orimora-app/orimora/commit/8356687300547acd220456225617e35f11d6a576))
* **config:** close registration by default ([e5084d7](https://github.com/Orimora-app/orimora/commit/e5084d78aa73bc18da3771d9ff4af25e77287b5d))
* **db:** add user_identities ([7342cc6](https://github.com/Orimora-app/orimora/commit/7342cc6b17e49bd4a02110340085f961a02847f1))
* **deps:** ioredis 6 and bullmq 6 ([34ee991](https://github.com/Orimora-app/orimora/commit/34ee99135ca0d48bf35f358cb3d603cc2117844f))
* **deps:** jsdom 31, isomorphic-dompurify 4, web-push 4 ([dddaf97](https://github.com/Orimora-app/orimora/commit/dddaf97dacdc51fc2f18441ab4779e0dac25952c))
* **deps:** markdown-it 15, diff 9, pragmatic-drag-and-drop 4 ([e0275c3](https://github.com/Orimora-app/orimora/commit/e0275c337841891f618eee397375a800dd624813))
* **deps:** mermaid 12 ([cff7aff](https://github.com/Orimora-app/orimora/commit/cff7aff8db08a4f0b61e7bb3d7dd6dff0be74da6))
* **deps:** paraglide-js 3 ([086586e](https://github.com/Orimora-app/orimora/commit/086586e30389bf5c50d30ca346b441e4817985af))
* **deps:** postgres.js 4 ([9808058](https://github.com/Orimora-app/orimora/commit/9808058bd6fe6da8ccf51e98632186ad17845638))
* **deps:** SvelteKit 3, adapter-node 6, cookie 2 ([7490797](https://github.com/Orimora-app/orimora/commit/749079716a112e284ec8b77ba999c6d42e42a7c4))
* **editor:** compare document bodies by content, not by shape ([e0fb092](https://github.com/Orimora-app/orimora/commit/e0fb0920a23eb2c94c4f11da6cdcc0d7381929ad))
* **editor:** convert block-level Markdown pastes and .md drops into real blocks (UX-B/C) ([e0b20a0](https://github.com/Orimora-app/orimora/commit/e0b20a005defe2105e89e9f5d072b6f716a6c791))
* **editor:** cut / copy / paste in the block context menu (UX-E) ([f99374b](https://github.com/Orimora-app/orimora/commit/f99374b25af855b0072640ec46e9bbec0fe74a6b))
* **editor:** fullscreen viewer with zoom and pan for Mermaid diagrams ([487b4e2](https://github.com/Orimora-app/orimora/commit/487b4e2bbbae567264c006a6b3a1c65a9a0bac34))
* **editor:** insert a link card when a URL cannot be framed ([1d96159](https://github.com/Orimora-app/orimora/commit/1d9615969f68029c9c22cb8508f6c7990e954702))
* **editor:** keep unsent changes on the device and show the true save state ([7292220](https://github.com/Orimora-app/orimora/commit/7292220248e8b28d9929a3de81fa4fd4bf5263dd))
* **editor:** mermaid diagrams follow the app theme (UX-D) ([a4db540](https://github.com/Orimora-app/orimora/commit/a4db540d4f5b767f8fc606133c3ef23e314181fb))
* **editor:** one writer for a collaborative body and its projection ([28bf809](https://github.com/Orimora-app/orimora/commit/28bf80928c2cc7ae9a3bbc42f0984223dc04e367))
* **editor:** side effects follow the stored change, credited to its authors ([8f1dfe9](https://github.com/Orimora-app/orimora/commit/8f1dfe92e38f5ce000fc2b6ff8e2c248252bb252))
* **editor:** store collaborative documents through the single writer ([481a784](https://github.com/Orimora-app/orimora/commit/481a784857dcfdae21b6d1961a9b143b97053a6a))
* **editor:** support Loom, Miro, Spotify, CodePen, Canva and Google Docs embeds ([3e6eba3](https://github.com/Orimora-app/orimora/commit/3e6eba3daa321fb7dbce3350534d16e82c525fdc))
* **editor:** the editor stops sending the body over HTTP ([cc4ef57](https://github.com/Orimora-app/orimora/commit/cc4ef5769fa962d027dee4bf6406f3cb579a056e))
* **editor:** write port commands through the single writer, under the save mutex ([43e0db7](https://github.com/Orimora-app/orimora/commit/43e0db7eca1032e0ec137902c9fa04c4fa978812))
* **home:** choose the language of the starter structures ([87dad29](https://github.com/Orimora-app/orimora/commit/87dad29e3757814c7832487bf255937ed1c9e664))
* **home:** setup list and a usable empty state on the home page ([2de03a6](https://github.com/Orimora-app/orimora/commit/2de03a66cc6a881e85bc4545573f00c44d7f22d7))
* **home:** starter structures for a new workspace ([8177a61](https://github.com/Orimora-app/orimora/commit/8177a615f791fe6d2e27dbc341cd58439169d17c))
* **markdown:** make callouts, formulas, mentions and embeds survive the round-trip (MD-1…MD-9) ([f3c4a23](https://github.com/Orimora-app/orimora/commit/f3c4a233faf1f8fdd7a2f25b588ea37ad49a5065))
* **mcp:** add bodyVersion, the change counter every write path bumps (MCP-C) ([abb58d5](https://github.com/Orimora-app/orimora/commit/abb58d560b15395052f9a79869c1414baf2ce36e))
* **mcp:** add patch_document — anchored, structural, conflict-detecting (MCP-B) ([4373257](https://github.com/Orimora-app/orimora/commit/4373257ba5539f491c759d0ae57f0e717f06ff87))
* **mcp:** refuse lossy Markdown body replaces and disclose fidelity (MCP-A) ([62e54b1](https://github.com/Orimora-app/orimora/commit/62e54b1f1e3b585195f97710d3058c9a06718430))
* **members:** let an admin remove a member's sign-in links ([8d56a11](https://github.com/Orimora-app/orimora/commit/8d56a11e2a4c694bcf7c9f46a7a0abba3c3a832d))
* **mfa:** complete the recovery chain for a lost second factor ([e962e61](https://github.com/Orimora-app/orimora/commit/e962e6149a96c8e88a51282bb4c590f9b6a0e083))
* **mfa:** reset a lost second factor from the server shell ([938e32c](https://github.com/Orimora-app/orimora/commit/938e32c569aea7862e53c937a1cae2c2684cf6b7))
* **ops:** read-only report of documents whose Yjs state and content differ ([fd58c83](https://github.com/Orimora-app/orimora/commit/fd58c831cbbd3bb8ae9f5e06aeab978597388301))
* **search:** one search entry point that opens the command palette ([4401d3c](https://github.com/Orimora-app/orimora/commit/4401d3c6b234cb803b7f6b30e35b90947657df8f))
* **sidebar:** "New document" / "New sub-document" in both context and kebab menus (UX-A) ([a16061a](https://github.com/Orimora-app/orimora/commit/a16061ac0abe97b5add87b00fb2f574fbe54c54a))
* **sso:** audit adding, switching and removing an identity provider ([0fe75cb](https://github.com/Orimora-app/orimora/commit/0fe75cb56a449f6a7a917694139108686f9e331b))
* **sso:** create accounts on first sign-in per provider, with a default group ([654a696](https://github.com/Orimora-app/orimora/commit/654a696be1252ec2ff45282b6f8cf2f2e013e14c))
* **sso:** edit an existing identity provider ([06b069e](https://github.com/Orimora-app/orimora/commit/06b069ec614112f891fbdd3dd38b99297c18a9d2))
* **tour:** optional five-stop product tour ([e0af638](https://github.com/Orimora-app/orimora/commit/e0af6386ab20d023d39f82092f0a31fec7365d3e))


### Fixed

* **ai:** keep provider details from members, harden redirect check ([f0c6c88](https://github.com/Orimora-app/orimora/commit/f0c6c886587bf2e7922ea492571e339659c9d6bb))
* **ai:** show a setup hint instead of "HTTP 422" when no provider is configured ([c2e0cd8](https://github.com/Orimora-app/orimora/commit/c2e0cd86f80f95bdc5e947af328483e7591f4d73))
* **attachments:** protect history-only image refs from the dereference GC (TD-3) ([c44354a](https://github.com/Orimora-app/orimora/commit/c44354ab4ac9b938b0649d17fc8bca1f70e74c1b))
* **auth:** ask for TOTP on every single-factor sign-in ([0a72f1a](https://github.com/Orimora-app/orimora/commit/0a72f1a4375ffb02548bf6b9c74cca320d2513f2))
* **auth:** explain a closed registration on the login page instead of a bare 403 ([e27e28b](https://github.com/Orimora-app/orimora/commit/e27e28b914e93b9a4188505e0f57d8abbf731cd3))
* **auth:** reject a sign-in whose ID token fails validation ([5ed474d](https://github.com/Orimora-app/orimora/commit/5ed474d27aa54e800a5c6302c47081a8a47f5e9e))
* **auth:** say so when sign-in mail cannot be delivered ([546086e](https://github.com/Orimora-app/orimora/commit/546086ed7100beb00a356f1efaf2231f8ba8d8ec))
* **collab:** confirm stores as Yjs snapshots, so deletions count too ([caeef3b](https://github.com/Orimora-app/orimora/commit/caeef3b9d019857f3a00744082cbc7f23dc3045b))
* **collab:** confirm stores to the editor; drop local copies only once stored ([317c5d0](https://github.com/Orimora-app/orimora/commit/317c5d035e9f36a6b69e09f27572788c4cb1e434))
* **collab:** create the Yjs row when loading, under the document row lock ([6dc2568](https://github.com/Orimora-app/orimora/commit/6dc2568d789d790a1615a3760d82b1c4c41e37b3))
* **collab:** cut collab sockets that do not finish the close handshake ([57bbd18](https://github.com/Orimora-app/orimora/commit/57bbd18260dbc9aeed0441426d9c1137d0188901))
* **collab:** fail the load instead of loading an empty document ([1f1f071](https://github.com/Orimora-app/orimora/commit/1f1f07119e75804a53c5007c0d4426e8fedb7a9f))
* **collab:** fewer false changes, clearer errors, bounded waits ([1ebcef1](https://github.com/Orimora-app/orimora/commit/1ebcef121a799adde376b927178b78634a2af761))
* **collab:** keep document text out of error reports and logs ([98ff7ff](https://github.com/Orimora-app/orimora/commit/98ff7ffe83b4596c65d4f0b54404ebc60775e96e))
* **collab:** keep editor typing out of a body command's commit ([3dae700](https://github.com/Orimora-app/orimora/commit/3dae700457e1831a90c3f80f1e22af9df67be512))
* **collab:** keep port commands from taking editor changes or leaving failed ones ([ba2f3ea](https://github.com/Orimora-app/orimora/commit/ba2f3ea5e5ef852eb3b545d7e7e193f2a22b8049))
* **collab:** retry a store after a transient failure instead of losing it ([3332f7c](https://github.com/Orimora-app/orimora/commit/3332f7c95626abb25d9e0c998faa521b4ba2a733))
* **collab:** retry stores when the database drops, and report the first failure ([50c729b](https://github.com/Orimora-app/orimora/commit/50c729bfe8638ed0716e8a9f6819a484f100958a))
* **config:** require DATABASE_URL and REDIS_URL in production ([a52d0ba](https://github.com/Orimora-app/orimora/commit/a52d0baa68b128009ed871019902ca9e61bf345b))
* **csp:** let block embeds actually load instead of blocking every iframe ([a3cd4c0](https://github.com/Orimora-app/orimora/commit/a3cd4c059cf2f63efaab0d62274fe7a93ab7c14e))
* **editor:** apply critic-pass findings across the UX packages ([3388a95](https://github.com/Orimora-app/orimora/commit/3388a9594ee293cc7e54d9c97ac5b7eb2e5b13a0))
* **editor:** check every logout and send it with a copy of the form ([0f58f62](https://github.com/Orimora-app/orimora/commit/0f58f625ec919869c98a73da841cd7023dc03787))
* **editor:** draw diagram labels in the font they are measured in ([d9ff908](https://github.com/Orimora-app/orimora/commit/d9ff908d618cf3b65702a06c2c7d535ecbd098e9))
* **editor:** drop local copies on a late denial; keep what cannot be adopted ([0cddac3](https://github.com/Orimora-app/orimora/commit/0cddac3c18e12ce97c523e6171e8bfdaf037a0b4))
* **editor:** keep a pending save with the document it was typed in ([464d54d](https://github.com/Orimora-app/orimora/commit/464d54d0b43efe9794d71c874648b8c2b56377f6))
* **editor:** keep diagram edge labels on the page surface in dark mode ([7e33b0e](https://github.com/Orimora-app/orimora/commit/7e33b0ee29cb4479345b3a410c2f57b59a6a5636))
* **editor:** keep the editor read-only until the first collaboration sync ([1b4dca7](https://github.com/Orimora-app/orimora/commit/1b4dca7c5f105a3930daef8b7705934fa22ebe7c))
* **editor:** keep the formatting menu and drag handle out of reading mode ([cc1cb49](https://github.com/Orimora-app/orimora/commit/cc1cb4901744789f4ad2190e7a2040817db82965))
* **editor:** logout clears this tab's buffer too; no leaked buffer on teardown ([95f04c9](https://github.com/Orimora-app/orimora/commit/95f04c99fd7e753a7c5cd40c08d1fb042fac92ff))
* **editor:** one index key per local buffer; expire buffers on app start ([63b2d79](https://github.com/Orimora-app/orimora/commit/63b2d7950a719d3f1640d15fada5e08c29ecbdc3))
* **editor:** write typed updates in batches; ask before closing while unwritten ([24affcf](https://github.com/Orimora-app/orimora/commit/24affcf2b7019f6fd2b1ee8204c59a7e992bfa7e))
* **forms:** give select arrows room instead of the flush native one ([4ddac96](https://github.com/Orimora-app/orimora/commit/4ddac962785a064d755876a82cc45fcde89d0f00))
* **gamification:** separate the three figures in the top-bar pill ([d4e5024](https://github.com/Orimora-app/orimora/commit/d4e5024ec859a8372e7da61fdbd47acee1f21636))
* **groups:** unblock UI group creation — Svelte swallowed {6} in the color pattern ([c886ab6](https://github.com/Orimora-app/orimora/commit/c886ab6b82c0c53cce6e4e3e4731f251820a04ba))
* **home:** make starter structures an admin action with safe reuse ([ac32afa](https://github.com/Orimora-app/orimora/commit/ac32afa6aec592c33e4a565bedabde2556f3e8e2))
* **home:** match setup-list link labels to the settings navigation ([59eb17b](https://github.com/Orimora-app/orimora/commit/59eb17bb200619ddf1e5383b1bc1d8b11fa04c9c))
* **markdown:** close the embed allowlist bypass and stop destroying LaTeX escapes ([a79a41c](https://github.com/Orimora-app/orimora/commit/a79a41ceb3e636c9cbceedfaa12513298c4a98ff))
* **mcp:** apply critic-pass findings across MCP-A/B/C ([7f17431](https://github.com/Orimora-app/orimora/commit/7f17431305864d84a830594b2204cdae71b367c7))
* **mcp:** repair five type errors the pre-push check caught ([8cf88b6](https://github.com/Orimora-app/orimora/commit/8cf88b6327c5d85237096693d05709f32737c227))
* **mentions:** recognise user:&lt;uuid&gt; mention ids ([c3304ee](https://github.com/Orimora-app/orimora/commit/c3304eed4d2400515a540982a363d6d894f9e037))
* **pwa:** start the installed app at /home instead of / ([66ff57f](https://github.com/Orimora-app/orimora/commit/66ff57f6e84c14d88f142c62afac40ae3e3d6760))
* **queues:** remove the webhook cleanup scheduler left on the delivery queue ([9556088](https://github.com/Orimora-app/orimora/commit/95560885c59846518d51fcf94e81f2ed0a85eb5c))
* **release:** keep breaking changes on the 0.1.0 beta line ([f08d1be](https://github.com/Orimora-app/orimora/commit/f08d1be20e048e92d5e3d3c0fc855f8cc076bf94)), closes [#61](https://github.com/Orimora-app/orimora/issues/61)
* **settings:** lay out every settings page in one centred column ([177af20](https://github.com/Orimora-app/orimora/commit/177af205651e0f67fe75241f7b8281286ee2cf55))
* **sidebar:** doc-drags no longer reorder collections; drop matches the indicator ([fda7c4e](https://github.com/Orimora-app/orimora/commit/fda7c4e3f5bcdc407aa090efe8ee26d1451af1e8))
* **ui:** review findings on tour, search, selects and editor modes ([87da283](https://github.com/Orimora-app/orimora/commit/87da2839427074bb08a1eafd409ca61e5fc644dc))
* **v1:** refuse lossy Markdown body replaces on the public API too ([50ac396](https://github.com/Orimora-app/orimora/commit/50ac39654768165faf5eb80d0c0a6d68286d3d59))
* **v1:** stop the fidelity guard from blocking every document with an image ([f2f16d3](https://github.com/Orimora-app/orimora/commit/f2f16d33eef98ee94078c06475d8a8edf1d446d9))


### Changed

* **collab:** split the port's commit into its own module; absolute imports ([78fdfd5](https://github.com/Orimora-app/orimora/commit/78fdfd5538efae458645388c41cf8baa322feedf))
* **deps:** prettier-plugin-svelte 4 ([9b8328d](https://github.com/Orimora-app/orimora/commit/9b8328dae795591f46b23f0ef61b172268d65827))
* **settings:** centre the column through padding instead of a wrapper ([ca297bb](https://github.com/Orimora-app/orimora/commit/ca297bb086dad4364063e68eadc6562843827da8))

## [0.1.0-beta.28](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.27...v0.1.0-beta.28) (2026-08-16)


### Fixed

* **auth:** carry the next deep link through the magic-link flow ([3f6d624](https://github.com/Orimora-app/orimora/commit/3f6d62426ee28ec53d33cf2b72ca5ac47a0e6823))
* **oauth:** exempt the token/revocation endpoints from Kit's CSRF origin check ([b914dad](https://github.com/Orimora-app/orimora/commit/b914dadafe972b9b534514ec0c47ae15c9dabbd5))
* **oauth:** route consent redirects through a same-origin interstitial ([a183483](https://github.com/Orimora-app/orimora/commit/a18348338c1858cf4e5b274aefe8f6817798f3f2))

## [0.1.0-beta.27](https://github.com/Orimora-app/orimora/compare/v0.1.0-beta.26...v0.1.0-beta.27) (2026-08-13)


### Added

* **invite:** explain the passwordless login and welcome new members ([e2f33c1](https://github.com/Orimora-app/orimora/commit/e2f33c19f2f6dc4e0a2c7baff6427ff8ab3641ec))


### Fixed

* **auth:** gate the target collection on document create (OC-6) ([5a4860b](https://github.com/Orimora-app/orimora/commit/5a4860b8a7bec1b59ed1060436aa811da2de95ff))
* **auth:** open collections grant the team default permission (OC-1, OC-5) ([826a912](https://github.com/Orimora-app/orimora/commit/826a912e1203c386dc11f0f8cde4abce16d2270e))
* **collab:** never replace visible content with an unsynced Y.Doc (OC-3, OC-4) ([7f07024](https://github.com/Orimora-app/orimora/commit/7f07024457e387d5136586146382d56e6d1e2103))
* **collab:** render the editor honestly read-only without write access (OC-2) ([beb3cc3](https://github.com/Orimora-app/orimora/commit/beb3cc35ab50b838140de32474bdf07b6570e0ee))
* **docker:** build the client bundle with NODE_ENV=production ([6dbbd42](https://github.com/Orimora-app/orimora/commit/6dbbd42ca76bc159fcbb194fae53a08e6b1bdeed))
* **editor:** bind undo/redo keyboard shortcuts in collab mode ([2f7c0d2](https://github.com/Orimora-app/orimora/commit/2f7c0d2e74451fdffbfe3253e18b98e14128898b))
* **theme:** accept "orimora" palette in preferences schema ([0cf17fd](https://github.com/Orimora-app/orimora/commit/0cf17fdf33eeca7836267857de7e431a08523f43))

## [0.1.0-beta.26] — 2026-06-29

### Fixed

- **Authorizing multiple AI assistants no longer logs them all out** — when more than one Claude connector was authorized for the same account, a single connector refreshing a slightly stale token would revoke _every_ session at once, forcing repeated re-authorization. Reuse-detection now revokes only the affected session's token chain, so other connected assistants stay signed in.
- **MCP document listing respects the collection filter** — the `list_documents` tool, when filtered to one collection while sorting by most-recent, returned documents from all collections (the count was scoped but the list was not). It now returns only the requested collection's documents.

## [0.1.0-beta.25] — 2026-06-29

### Added

- **Gamification at a glance in the top bar** — your current streak, level and XP now appear as a compact pill in the top bar across the whole app, linking straight to the achievements section on the home page (previously the XP bar lived only in the sidebar).
- **Reworked document header** — the breadcrumb and all document actions (publish status, read/edit, icon, focus mode, the actions menu and the panel toggle) are merged into a single, aligned top bar. The publish status is now a clear dropdown, long titles wrap instead of being cut off, the document icon hangs in the margin so the title stays flush, and the action labels collapse to icons automatically when space gets tight.

### Changed

- **Document view visual refresh** — the document now sits on the light “paper” surface while the surrounding chrome (sidebar, top bar, side panel) shares one calm tone, so the document is clearly framed. Sub-documents sit in a bordered container, the required-reading bar and the version-compare view adopt the matching surfaces, and the top region reads as one seamless band.
- **Gamification reliability hardened** — point awards are now atomic and race-safe (no double awards, no orphaned badges), badge bonus XP is granted exactly once, and the point actions that had silently stopped firing are wired up again — so streak, level-up and milestone notifications work as intended. Internally the engine was split into focused modules and the daily-activity award no longer hits the database on every page navigation.
- **Leaderboard moved into the home achievements hub** — rankings, your badges and your progress now live on the home page instead of a separate route.

### Fixed

- **The right side panel remembers its state** — its open/closed state and active tab now persist across document navigation, and entering focus mode closes it cleanly.
- **No more theme flash on load** — the colour palette, typography and team branding are applied before first paint, eliminating the brief flash of the default theme.
- **Inflated badge counts corrected** — a data cleanup removes stray “Expiry Test” badges that had leaked into the global badge set and were padding everyone’s badge totals.
- Assorted Orimora-theme polish — comment buttons use the palette accent on hover (no longer blue), and hardcoded colour fallbacks were replaced with theme tokens.

### Security

- **The leaderboard no longer exposes teammates’ e-mail addresses** — the data sent to the browser dropped the e-mail field it never displayed; users without a name now show a neutral label. (The capability-gated admin gamification tools still resolve e-mail for user management.)

## [0.1.0-beta.24] — 2026-06-29

### Added

- **Collaborative document history** — a new “History” tab on each document shows a per-author timeline of every change (with origin: editor, MCP, REST/Obsidian, restore, import), a rich inline/side-by-side diff for any entry or checkpoint, one-click restore to any point in time, and named checkpoints you can create, restore, diff (“changes since here”) and delete. It is backed by the realtime CRDT itself (an append-only update log), so it captures _every_ writer — the editor and all external integrations — not just periodic snapshots, and a restore is applied as a collaboration-safe merge rather than an overwrite.
- **Configurable history retention** — a workspace setting controls how many recent document versions are kept (default 50, range 5–500). Older fine-grained history _and_ its snapshots are compacted away beyond that window to bound storage; named checkpoints always survive.
- **“Orimora” brand theme + typography** — a new selectable colour palette (Pergament & Terracotta in light, Espresso in dark) under Settings → Theme, and a new typography preset (Newsreader for headings, Hanken Grotesk for text and UI, self-hosted) under Settings → Typography. Both are opt-in and independent — the colour palette and the font set are separate settings, freely combinable; defaults are unchanged.

### Removed

- **Retired the old revision-snapshot system** in favour of the collaborative history above (BREAKING). The throttled per-document revision snapshots are no longer written, and the following internal endpoints are removed: `documents.revisions`, `documents.revisionDiff`, `documents.deleteRevision`, and the `revisionId` option on `documents.restore` (which now only restores a trashed document — point-in-time rollback moves to `documents.historyRestore`). The old “maximum revisions per document” setting is replaced by the configurable history retention above. Existing pre-migration revision snapshots are not carried over.

### Security

- **Permanent trash deletion is now authorized** — permanently deleting a document from the trash, and emptying the trash, previously required only being signed in: any team member could permanently destroy any document in their team (including ones in restricted collections they cannot read) and even live, non-trashed documents via a crafted request. Both actions now require the same authority as the regular delete (the `document.delete_any` capability plus per-document access), and only documents actually in the trash can be hard-deleted.
- **Document reordering enforces per-document access** — drag-reordering a document in the sidebar now checks write access on that specific document, not just the global capability, closing an IDOR where a member could move documents they may not edit.
- **Restricted-collection documents no longer leak into trash, archive and sidebar lists** — these listings now filter through the same read policy as every other read surface, so documents in collections a member cannot access no longer appear there.
- **Document modifier identity is server-derived** — the “last modified by” field is now always taken from the authenticated user and can no longer be spoofed by the caller.

## [0.1.0-beta.23] — 2026-06-28

### Added

- **Transfer API-key ownership** — an API key's owner can now be handed over to another team member through an audited, double-confirmed flow (the initiator proposes, the recipient accepts). This is the recovery path for the unified-authorization behaviour change below: a key whose owner lost the required capability can be transferred to a suitable owner instead of breaking the integration. The token stays the same by default so integrations keep working; the recipient may optionally rotate it for a clean cut.

### Changed

- **External document writes are collaboration-safe** — writes from the MCP API and the REST/Obsidian API to a document that is open in the realtime editor now go through the shared CRDT instead of being silently overwritten by the editor. This covers all external write paths: HTTP MCP, the REST/Obsidian API, and the desktop/stdio MCP transport (the stdio client forwards writes to the app so it never loses data nor opens a second collaboration server).

### Security

- **Unified API-key authorization** — an API key now authorizes as its owning user's _current_ capabilities (in addition to the key's scope and collection access), and never more than the owner can do. This closes a gap where a write-scoped key could act beyond its owner's permissions. **Behaviour change:** a key whose owner no longer holds the required capability now returns `403` instead of succeeding — re-grant the capability to the owner, or transfer the key's ownership to a suitable user via an audited, double-confirmed handover (see _Added_ above).
- **Folder-share links no longer expose drafts via collection export** — a published-only folder-share token could download a ZIP/HTML export of a shared collection that included the full content of unpublished draft documents, bypassing the published-only restriction every other read surface enforces. The export is now filtered to published documents for these tokens.

## [0.1.0-beta.22] — 2026-06-22

### Added

- **Secure email-change flow (dual confirmation)** — changing your account email now requires confirming from **both** the old address (to authorize) and the new address (to verify) before it takes effect. The old mailbox gets an early-warning email with a one-click reject link plus a notification after the change. A system-admin recovery override exists for the case where the old mailbox is no longer reachable.
- **SMTP gating** — email-dependent UI (email change, invitations) now reflects whether SMTP is actually configured and reachable, instead of failing silently. Admins get a live "test SMTP connection" action under settings.
- **Workspace owner protection** — each workspace now has an explicit, protected owner (distinct from system-admin). The owner can't be suspended, removed, demoted, or deleted out from under the team, and ownership can be transferred (owner-only, step-up protected, audited) from team settings.
- **Per-type × per-channel notification matrix** — the three global notification toggles plus mute list are replaced by a transparent grid of every event type × {In-app, Email, Push}. Each cell shows the _resolved_ state the send path actually uses. **Email and push are now off by default** and opt-in per event; in-app stays on.
- **AI is now the 5th document side-panel tab** — the assistant moved from a separate floating panel into a tab alongside Contents / History / Backlinks / Comments in one dockable right rail. The running stream and your typed prompt survive switching tabs; `Cmd/Ctrl+Shift+K` toggles it, and your open tab is remembered per account.
- **AI model discovery for OpenAI-compatible endpoints (BYOK)** — Settings → AI gains a "Load available models" button that queries the endpoint's `/v1/models` and fills the dropdown with real model names instead of typing exact tags by hand (Ollama / OpenRouter / OpenAI / custom).
- **Editor: block reordering** — top-level blocks can be moved with a drag handle (mouse and touch) or by keyboard (`Alt/Option + Shift + ↑/↓`).
- **Editor: "Turn into" + right-click context menu** — the bubble menu gains a "Turn into" dropdown (Text / H1–H3), and blocks have a right-click menu with Duplicate, Turn into, Copy link to heading, and Delete block.
- **Editor: single-row formatting toolbar** — the two-row toolbar is consolidated into one centered row with a block-type dropdown, a list dropdown (bullet / numbered / task), inline styles, and standalone image/link/table/rule icons. Task-list checkbox alignment is fixed.
- **Theme: warm/cool palettes and new themes** — a tint axis (neutral / warm / cool) sits orthogonal to light/dark under the new **Settings → Appearance** group. Added Dracula/Alucard and Everforest themes, plus a custom palette (pick a background + text anchor, the rest is derived).
- **Rename collections from the sidebar** — via the context menu and kebab dropdown (gated on write access).
- **Settings pages fully localized (EN + DE)** — pages that were partly or entirely German-only (notably Admin → Storage) are now fully localized; English users no longer see German strings.

### Changed

- **AI panel decomposed and faster** — refactored out of one large component into a tested reactive core; streaming preview rendering is throttled (no more O(n²) re-parsing on long responses), and Mermaid fences render consistently across panel / slash / selection-insert paths.
- **Document side panel is a real layout column** — on desktop, opening the right panel shrinks the content column natively (CSS grid) instead of overlaying it; stays a drawer on mobile. Resizable (pointer + keyboard) with persisted width; collapses to a single icon-only toggle down to 360px.
- **Notification noise reduced** — a server-side cooldown plus in-app coalescing and a content-equality gate kill the autosave notification storm (one fan-out per editing burst, no duplicate unread rows, no-op saves don't notify). MCP-driven edits now notify readers too, matching the REST/v1 paths.
- **Promoting a member to Admin now asks for confirmation** (it grants full workspace access). Member/Viewer changes are unaffected.
- **SSO discovery rate limiting is now per-email** (5/min) with the IP bucket reduced to a coarse DoS guard — a shared office IP behind CGNAT can no longer lock everyone out of SSO discovery.
- **Localized AI prompts and empty states** — German quick-prompt buttons insert German prompts (previously English), and an empty model response shows a localized empty-state instead of a raw provider error.
- **Obsidian wording corrected** — docs and README describe the plugin as explicit push/pull commands, not a continuous two-way sync.
- _Internal:_ test-suite audit + hardening; the coverage gate was repaired (it had been silently measuring 0% everywhere and passing vacuously) and re-pinned to honest thresholds; new blocking lint gates (repository write-boundary, no-DB-in-routes layering, soft-delete readers, file-size budget, conventional-commit + secret pre-commit hooks); oxlint warnings are now hard CI failures; code comments and test titles translated to English; docs upgraded to Starlight 0.40 / Astro 6.4.8.

### Fixed

- **Soft-deleted documents and collections no longer leak (P0-1…P0-7)** — trashed items were still surfacing in backlinks (panel + link index), the collaborative editor, notification fan-out, template conversion, collection export/import, dashboard counts, breadcrumbs, and search. All readers now filter `deletedAt`, and a CI gate prevents new unfiltered readers. No cross-tenant exposure was involved.
- **Team-branding reset** persisted black (`#000000`) instead of clearing the brand color; reset now clears it so buttons follow the active theme again.
- **Unsaved tab/panel state on navigation** — a tab change made just before navigating away (and an in-progress panel resize on unmount) could be lost; both are now flushed/released on cleanup.

### Security

- **SCIM deactivation hardened (off-boarding + last-admin)** — the last-admin lockout guard, credential revocation, and collab-socket termination previously ran only on the SCIM `DELETE` verb. `PATCH/PUT active:false` (the canonical Okta/Entra deprovisioning op) and provisioning bypassed all three, allowing tenant lockout and "deactivated" users keeping live sessions, API keys, and OAuth tokens. Every active⇔suspended transition now goes through one guarded path.
- **Unified SSO provisioning + cross-tenant guard** — the JIT team-binding and cross-tenant account-takeover guard, previously duplicated inline (and untested) in the OIDC and SAML callbacks, are unified into one provisioning use-case so the two security-critical paths can't drift apart. Pinned by characterization tests.
- **Infrastructure failures are no longer silently swallowed** — across ~190 audited catch blocks, DB/Redis/storage/queue faults during sign-in, SSO callbacks, search, backups, queue health, and step-up now escalate to the error tracker instead of being logged-and-continued. Magic-link send failures return a neutral 503 and alert rather than faking success.
- **Email-change tokens** are hashed at rest with a dedicated secret, single-use, and race-safe; the apply is transactional.
- **Dependency advisories cleared** — `yarn audit` is clean again (notably nodemailer → 9.x for a CRLF/TLS issue, plus dompurify, vite, undici, ws, hono, markdown-it patches).

### Migration notes

- **Migrations 0089–0092** run automatically on deploy (`docker-entrypoint.sh`): `0089` adds the sparse notification `channels` column with a privacy backfill, `0090` drops the legacy notification columns (expand-contract, safe for a rolling deploy), `0091` adds the dual-confirmation email-change tokens, `0092` adds the protected `teams.ownerUserId`.
- **Behavioral default change:** after upgrade, **email and push notifications are OFF by default** for every user (the 0089 backfill); users opt back in per event in the new notification matrix. In-app notifications are preserved.
- **No new required env var.** The email-change secret falls back to existing secrets (a dedicated `EMAIL_CHANGE_SECRET` is recommended in production). The only `.env.example` additions are the optional, commented `ADDRESS_HEADER` / `XFF_DEPTH` trusted-proxy settings (for correct client IPs / rate-limiting behind a reverse proxy outside the Coolify path).

## [0.1.0-beta.21] — 2026-06-17

### Added

- **MCP OAuth 2.1 for mobile** — the Claude mobile app and claude.ai Custom
  Connectors can now authorize against `/api/mcp` via a browser OAuth flow
  (Authorization Code + PKCE + Dynamic Client Registration). Discovery is served
  at `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server`;
  a consent screen lives at `/oauth/authorize`. Connected apps are listed and
  revocable under **Settings → Developers → Authorized Apps**. Refresh tokens
  rotate with reuse-detection; access tokens are short-lived and audience-bound.
  See `guides/mcp` → "Claude Mobile / Custom Connector (OAuth)".
- **Per-user web-push channel toggle** — push notifications can be disabled per
  account (not just per device) under Settings → Notifications.

### Changed / Migration notes

- Existing `kb_…` API keys are **unchanged** — Cursor / Claude Desktop / Obsidian
  keep working exactly as before. The OAuth flow is additive.
- `MCP_OAUTH_ENABLED` defaults to **true**. Self-hosted operators MUST set
  `APP_URL` to their public **https** origin (the OAuth issuer is derived from
  it); enabling OAuth while `APP_URL` is on localhost logs a warning and hands
  out unusable discovery URLs. New env vars (`MCP_OAUTH_*`,
  `OAUTH_REGISTER_RATE_LIMIT_PER_HOUR`) are documented in `.env.example`; all
  have safe defaults. Set `MCP_OAUTH_ENABLED=false` to present as Bearer-only.
- New migration `0068_oauth_mcp_tables` adds five `oauth_*` tables.

### Security

- **Account deletion can no longer orphan a workspace** — the sole remaining
  administrator is blocked from deleting their own account (checked up front and
  again at email-confirm time); transfer admin rights to another member first.
- **Workspace deletion hardened** — now transactional (members detached, their
  sessions revoked, and the team dropped atomically), step-up protected for admins
  who hold a second factor, and audited (`team.delete`) before the cascade.

## [0.1.0-beta.20] — 2026-05-16

**Dependency consolidation + runtime LTS migration release.** 22 commits
on top of beta.19, focused on bringing the entire toolchain forward in
controlled waves with full local test gates between each merge.

### Drag & Drop stability note

**Zero DnD files touched since beta.19** — `src/lib/components/sidebar/`
and `src/lib/components/editor/` are byte-identical to the beta.19 tag.
The Tiptap 3.22 → 3.23.4 bump did not pull in any DnD-relevant changes
(it only added `autoTrim` to CharacterCount). The sidebar Drag & Drop
remains pinned to the post-`b96a5b3` known-good state.

### Runtime

- **Migrated production runtime to Node 24 LTS (Krypton)** across all
  layers in a single coordinated commit: Dockerfile (`node:22-alpine` →
  `node:24-alpine` for both `base` and `production` stages),
  `@types/node` (`^22` → `^24`), CI `NODE_VERSION` env (`22` → `24`),
  and introduced an `engines.node: ">=22.0.0"` floor.
- **Rejected Dependabot's auto-proposed Node 26 (Current) bump (#8)** —
  the Node.js project explicitly states production should only run
  Active or Maintenance LTS. Node 26 only becomes LTS in October 2026.
  Same rationale for closing `@types/node@25` (#18).
- **Added LTS guardrails to `.github/dependabot.yml`**: semver-major
  bumps for `@types/node` and Docker `node` are now ignored so future
  Current releases can't sneak in.

### Build / Toolchain

- TypeScript `5.9.3` → `6.0.3` (#22) — clean compile, no source changes
  required.
- Vite `6.x` → `8.0.13`, `@sveltejs/vite-plugin-svelte` `5` → `7`,
  SvelteKit `2.57` → `2.60` (#13).
- vitest `3.x` → `4.1.6`, `@playwright/test` `1.49` → `1.60`,
  `@vitest/coverage-v8` `4` (#16).
- svelte-check `4.4.6` → `4.4.8` (#19), Prettier `3.8.3`, oxlint
  `1.65.0`, lint-staged `15` → `17` (#17), zod `4.3.6` → `4.4.3` (#20),
  Tiptap group `3.22` → `3.23.4` (#14), katex `0.16.45` → `0.16.47`
  (#21), @inlang/paraglide-js `2.15` → `2.18` (#24).

### Runtime libraries

- **Hocuspocus `3.4.4` → `4.0.0`** (#15) — required source change in
  `src/lib/server/collaboration/hocuspocus.ts`: the v4 API migrated
  `onAuthenticatePayload.requestHeaders` from a Node `IncomingHttpHeaders`
  object to a Web Standard `Headers` instance, and `handleConnection`
  now expects a Web `Request` instead of a Node `IncomingMessage`. Added
  a small `toWebRequest()` adapter and switched the cookie read to
  `requestHeaders.get('cookie')`. Collab tests 17/17 green.
- **undici `7.25.0` → `8.3.0`** (#27) — defensive source change in
  `src/lib/server/utils/safe-outbound-fetch.ts`: undici 8 enables HTTP/2
  by default, and we have no H2 test coverage for the outbound receivers
  (user-defined webhook URLs, OIDC providers, AI image hosts, URL unfurl
  targets). Pinned the SSRF-protected Agent to `allowH2: false` so
  behaviour matches undici 7 exactly. SSRF + webhook tests 24/24 green.
- bullmq `5.73.3` → `5.76.8` (#26), nodemailer `8.0.5` → `8.0.7` (#25),
  isomorphic-dompurify `3.9.0` → `3.13.0` (#23).

### CI / Actions

- All `actions/*` bumped (#9): `upload-artifact` 4→7, `checkout` 4→6,
  `setup-node` to v6.
- All `docker/*` bumped (#10): `login-action` 3→4, `metadata-action`
  5→6, `build-push-action` 6→7, `setup-buildx-action` to v4.
- `aquasecurity/trivy-action` `0.28` → `0.36` (#12).
- `softprops/action-gh-release` `2` → `3` (#11).
- Dependabot now targets `dev` instead of `main` for all three
  ecosystems (npm / github-actions / docker), restoring the
  `dev → main` flow defined in `.cursor/rules/git.mdc`.

### Fixed

- **F-03-018b** — invitation acceptance no longer writes the deprecated
  `users.role` column; user is attached to the appropriate system group
  (`Members` / `Viewers`) via `updateUserSystemGroup`. Added two
  regression tests in `src/lib/server/services/invitations.test.ts`
  (one for the `member` invite path, one for the `viewer` path).
- **F-03-018c** — first-admin onboarding refactored to
  bootstrap-groups-first → update user → assign Admins group. Stops
  the last in-tree write to `users.role`.
- **Phase 2 unblocked**: both fixes together clear the last productive
  writes to `users.role`, so the `DROP COLUMN users.role` migration
  planned for `v0.2.0` is now safe to run.

### Audit

- Two new findings tracked in `internal/audit-2026-q2/triage.md`
  (F-03-018b and F-03-018c) and both closed in the same release;
  status counts updated to reflect the maturity-doctrine correction
  (every known issue is filed as a finding, not silently absorbed).

### Known limitations carried over from beta.19

- Sidebar Drag & Drop has no automated test coverage — manual smoke
  test before each release is still required.
- F-08-006b structural rate-limit solution for `/api/mcp` (token-bucket
  or per-method buckets) is still queued as P2. The quick-fix raising
  the fixed-window cap to 240 req/min from beta.19 remains in place.
- 27 P2 / P3 audit findings remain open across packages 3–9.

---

## [0.1.0-beta.19] — 2026-05-16

**Big-bang release closing a ~3-month gap after beta.18.** No intermediate
tag was cut while the Pragmatic Drag & Drop migration (ADR 0002) stabilised;
this release marks the first known-good Snapshot after that work has settled.

### Drag & Drop stability note

The sidebar Drag & Drop has been **fully migrated** to
`@atlaskit/pragmatic-drag-and-drop` (ADR 0002), with auto-scroll and
tree-hitbox extensions. Stabilisation took multiple iteration passes
(`7b59f14` → `b96a5b3`). **No DnD code has changed since `b96a5b3`** — every
subsequent commit (audit waves, ADR 0004 role-migration, MCP fixes) leaves
the sidebar DnD untouched. If you observe regressions, the most likely
suspect is the original migration cluster, not the audit-driven changes
on top.

### Added

- **AI / LLM**
    - AI image generation via `/image` slash command, Replicate + OpenAI image
      providers, settings UI split into Text Models + Image Generation
      sections, full-width subdoc grid, localised 429s
      (`b0a07de`, `52e9285`, `74d781b`, `09b08b3`, `3a7148e`, `4c4f521`)
    - AI slash commands with inline prompt popup, i18n selection bubble,
      AI panel as side panel on desktop (≥1024px)
      (`006723d`, `826be5a`, `e042baa`)
    - Brain shortcut tools for Karpathy-style AI memory in MCP server, plus
      new internal docs section explaining the brain template
      (`249d09a`, `f76c4c2`, `fc6a273`)
    - Editor: TipTap undo/redo toolbar buttons (collab-aware), TrailingNode
      extension, Print / "Als PDF" action
      (`b82264b`, `e18e8e6`)
- **MCP HTTP transport**
    - Streamable HTTP endpoint hardened: per-API-key rate-cap, per-process
      AccessMap cache, audit log for write tools, `ai.use` capability gate
      on `ai.chat` / `ai.images.generate`
      (`787e062`, `880a184`, `8e7215d`)
    - SSE keep-alive heartbeat (`:heartbeat\n\n` every 15s) so idle GET
      long-polls survive reverse-proxy idle-timeouts (F-08-006c) — closes
      the reconnect storm that previously surfaced as "MCP server
      disconnected" in Claude Desktop
      (`642c09c`)
- **Collaboration**
    - Collection-level access control with restrict toggle, group support
      in collection access modal
      (`0e1b513`, `3854d53`, `5ef5c9b`)
- **Notifications & PWA**
    - Installable PWA shell + Web Push notifications
      (`86c6bc0`)
    - Admin-configurable gamification point expiry
      (`852defc`)
    - n8n bridge via `notification.created` webhook event
      (`9648594`)
- **Publishing & Export**
    - ZIP export of documents (Markdown + bundled images) from doc menu
      (`db24b5a`)
    - Publishing channels: UI ↔ schema sync, delivery_id consistency,
      image handling
      (`52291e5`)
- **Topbar / UX**
    - Clickable `Cmd/Ctrl + K` hint next to notification bell
      (`f60c0c3`)
    - Doc-page replaced status & view-mode buttons with segmented toggles
      (`642d334`)

### Changed

- **ADR 0004 — `role` → `capabilities` migration (Phases 1.1 → 1.5)**
    - `SessionUser.capabilities` is now the canonical authorisation surface;
      `SessionUser.role` removed from the internal surface (`45a184e`)
    - `users.role` DB column is now nullable; bootstrap migration handles
      NULL-role users explicitly (`a5c0dc2`, `f144805`)
    - `/api/v1/me` derives the legacy `role` field from capabilities and
      sends an HTTP `Sunset` signal (`3af0b00`, `e4e87f7`)
    - `/api/users.updateRole` deprecated in favour of
      `/api/users.updateSystemGroup`; old route still works as a forwarder
      but sends RFC 8594 `Sunset` + RFC 8288 `Link rel="deprecation"` + RFC
      9745 `Deprecation: true` on every response (`a339fd9`, `608a8cd`)
    - Internal `updateUserRole` service removed; replaced by
      `updateUserSystemGroup` which pivots system-group memberships
      transactionally with last-admin guard
- **ADR 0003 — Permission refactor sprint (Strang 1, Phases 1 → 5)**
    - Foundation: `assertResourceAccess` + fail-closed `canOnResource`
      (`6424fb3`)
    - Migrated `renameDocument`, `updateDocument`, `togglePublish`,
      `archive`, `unarchive`, `delete`, `restore`, `deleteRevision`,
      `saveDocumentContent`, `duplicateDocument`, Hocuspocus, Comments,
      Tags to the `ServiceActor` pattern
      (`631f9ef`, `f558334`, `b2cdf35`, `afa5506`, `6fcc4e2`, `091bf2c`)
    - Tags subsystem: ADR-0003 migration removed last permission-bypass
      surface; new bulk-resolve ACL helper for list contexts (perf)
      (`a139cdb`)
    - Removed dead `permissions.*` routes; hardened `setPermission`
      (`6e21b7f`)
- **Performance & types**
    - `noUncheckedIndexedAccess` enabled with `firstRowOrThrow` helper —
      services, routes, tests and Svelte components narrowed for the new
      nullable indexed access (ADR 0005)
      (`6159d84`, `4a2038b`)
- **CI**
    - Full suite runs on `main` only; PRs to `dev` run lint + build —
      keeps PR feedback fast without sacrificing the merge gate
      (`15be35e`)
    - Dependabot config for npm, actions and docker images
      (`0c3d7e1`)
    - Migration journal CI check + production image now includes schema
      TS sources for runtime drift detection
      (`5fb11da`, `9038790`, `d4cee2f`)
- **Queues**
    - Webhook cleanup worker split off the main worker; delivery
      concurrency bumped (`4de6d4a`)

### Fixed

- **Sidebar Drag & Drop (Pragmatic DnD migration)** — too many fixes to
  enumerate individually; the cluster culminates in `b96a5b3` ("prevent
  draggable-parent from eating doc link clicks + safer table menu
  pointer-events"). Touch / iPad support, cross-hierarchy moves,
  cross-collection moves, optimistic updates and drop indicators all
  validated against the new transport
- **Editor**
    - Duplicate `TrailingNode` extension removed (StarterKit already ships
      one) (`f745b3e`)
    - Bubble + table menus no longer intercept editor clicks (`51f82cd`)
    - `editorInstance` no longer nulled in doc-reset effect, force re-render
      on `setEditable`, persist view-mode (`cee6e41`, `39deb35`)
    - `/image` slash popup styled via theme tokens, no longer dismisses
      when clicking outside while typing (`47ce73d`, `3dd4582`)
- **AI image generation** — security & quality hardening pass post-MVP
  (`eb0a73b`)
- **Doc page** — single page-level scroll via `.main-content`, only
  breadcrumbs + toolbar sticky, `dvh`-safe heights
  (`0bcb08e`, `dd0f66f`)
- **Diff highlighting, Mermaid, toolbar / panel coupling** —
  `0f7f3f0`, `4f3075a`
- **Export** — attachment image URL rewriting on ZIP export
  (`393f0a9`)
- **Docker production image**
    - Runs as non-root (`43d48da`, F-11-001)
    - Includes `scripts/lib` (migration runner) (`48cb7b7`)
    - Fails CLOSED on migration crash — refuses to start server
      (`ae64cd8`)
- **E2E**
    - Pass `baseURL` to browser context in global-setup (`33b6283`)
    - Auth coverage expanded from 4 → 16 scenarios (F-12-013) (`463402f`)
- **Collaboration**
    - Allow any localhost port in dev for WebSocket origin (F-07-002
      follow-up) (`bf438dd`)
    - Cap persisted Yjs state size to defuse storage DoS (F-07-004)
      (`bba77b7`)
    - Contextual Escape + error handling in CommentPanel (F-07-005,
      F-07-006) (`6f1dd6b`)
- **MCP**
    - Per-API-key rate limit raised 60 → 240/min after production
      reproduction showed the original cap was too tight for legitimate
      Claude-Desktop init-bursts (F-08-006b) (`b640ddc`)

### Security

This release closes the bulk of the **2026-Q2 Audit** — 111 findings
fixed since beta.18. Highlights below; complete tracking lives in
`internal/audit-2026-q2/triage.md`.

- **All P0 + P1 findings closed** across packets 01 (auth/sessions),
  02 (permissions), 03 (API layer), 04 (public API/webhooks), 07
  (editor/collab), 08 (AI/MCP), 11 (Docker), 12 (CI/tooling)
- **Auth hardening** (Strang 1 Phase 4)
    - Cross-API-key forgery, magic-link token reuse, OAuth state binding,
      WebAuthn IDOR, brute-force per-IP rate limit, idle session timeout,
      fail-closed Redis on auth endpoints
    - (`c79262c`, `5daf11b`, `8ab6c47`, `ffc9dc9`, `974afd3`)
- **SSRF consolidation** with connect-time pinning across documents,
  webhooks, AI/MCP, publishing (F-03-005, F-04-006/007, F-08-003/004)
  (`a1cf9c1`, `1b34dd0`)
- **Path traversal** blocked in documents.export ZIP and
  publishing-git-mirror (`cd289a6`, `980aa75`, F-03-026)
- **Permission bypass cluster** — 3 P1 fixes
  (`64e7da7`, F-03-009 + F-03-027b + F-03-030)
- **Tag-permission group bypass** + DOA upsert (F-02-004) (`b2f329a`)
- **Comments cross-team resolve** via arbitrary comment UUID
  (F-03-025) (`6fcc4e2`)
- **MCP capability gate** for write tools + AccessMap cache
  (`880a184`, `8e7215d`)
- **Magic-bytes** validation on image uploads — avatars and team logos
  (F-03-004, F-03-022) (`d0bc96e`)
- **Rate-limit fail-OPEN** policy reviewed and documented; security
  endpoints + cost-bound endpoints (AI/LLM) now fail-CLOSED
  (`5daf11b`)
- **Markdown XSS** regression suite (F-03-007 verification) (`ad96236`)
- **Suggest mentions** rate-limited to prevent user enumeration
  (F-03-020) (`a8fa0b4`)
- **Restricted-tag ACL filtering** in user-facing listings (F-03-033)
  (`bc169ee`)
- **Internal error message** no longer leaked from `importMarkdownZip`
  (F-03-017) (`aae54e8`)
- **Email field** redacted from `users.list` for non-admin viewers
  (F-03-034) (`b10b474`)
- **`yarn audit`** went from 36 → 0 vulnerabilities (`779a394`)

### Deprecated

- `/api/users.updateRole` — use `/api/users.updateSystemGroup`.
  `Sunset: 2026-11-15` header sent on every response. Old route remains
  functional as a soft-deprecation forwarder during the deprecation window.

### Architecture Decisions (new ADRs)

- ADR 0003 — Service-Layer Permission Pattern (`ServiceActor`,
  `assertResourceAccess`)
- ADR 0004 — `role` → `capabilities` migration (Phases 1.1 → 1.5
  shipped; 1.3b + 2 still scheduled for v0.2.0)
- ADR 0005 — `noUncheckedIndexedAccess` + `firstRowOrThrow`

### Known limitations carried into v0.1.0-beta.19

- **`users.role` column** still written in two creation paths:
  invitation-accept (`services/invitations.ts:213-228`) and onboarding
  first-admin (`onboarding/+page.server.ts:82`). Bootstrap migrates
  immediately to groups so no auth drift, but both block the Phase-2
  `DROP COLUMN` migration in v0.2.0. Tracked as F-03-018b/c.
- **No automated tests** cover the sidebar DnD interaction layer.
  Manual smoke-test remains the only functional verification — please
  retest after any sidebar / editor / collab change.
- **MCP rate-limit is fixed-window**, not token-bucket. 240/min absorbs
  current init-burst patterns with the SSE-heartbeat in place, but the
  structural fix (per-method buckets or Lua-based token-bucket) is
  tracked as F-08-006b.

---

## [0.1.0-beta.18] — pre-history

Tagged before this Changelog existed. See `git log v0.1.0-beta.18` for
historical commits.
