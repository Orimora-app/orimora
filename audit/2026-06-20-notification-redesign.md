# Design-Doc: Notification-System Redesign (Typ×Kanal-Matrix, Privacy-Defaults)

- **Datum:** 2026-06-20
- **Branch:** `dev`
- **Status:** **Vollständig umgesetzt & deployt** (2026-06-20). Phasen 1–3 + N-4 in Release 1
  (`615d90b`, live + Migration `0089` angewandt); **Migration B (Alt-Spalten-Drop, `0090`)** als
  Release 2 nachgezogen, sobald Release 1 live war (Expand-Contract eingehalten). Details: §11.
- **Auslöser:** Kritische Untersuchung der Email-Benachrichtigungen bei Neuinstallation
  (Default „alles an" inkl. Email; Autosave-Spam; intransparentes Modell).
- **Format:** Finding-IDs `N-*` (im Code referenzierbar), konsistent mit `audit/`-Konvention.

---

## 1. Befunde (Ist-Zustand, am Code verifiziert)

| ID  | Befund                                                                                                                                                | Ort                                                                        | Schwere |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------- |
| N-1 | **Email standardmäßig AN** für alle. Fehlende `notification_preferences`-Zeile → `?? true`; DB-Spalten `default(true)`.                               | `notifications.ts:205`, `notify.ts:289-291`, `schema/notifications.ts`     | HIGH    |
| N-2 | **Defaults an mehreren Stellen dupliziert** → UI-Anzeige und Sende-Entscheidung können divergieren (Switch zeigt etwas anderes als gesendet wird).    | `getPreferences` (UI+single) vs. `notifyMany` inline                       | HIGH    |
| N-3 | **Kein Schwellenwert/Dedup/Cooldown.** UI-Autosave (`documents.update`) feuert je **1s** und fächert an **alle** Leser aus (In-App **und** Email).    | `doc/[id]/+page.svelte:580`, `documents.update/+server.ts:53`, `notify.ts` | HIGH    |
| N-4 | **Inkonsistente Trigger-Fläche.** REST/v1 benachrichtigen; Collab-Yjs (`store()`) und MCP (`saveDocumentContent`) nicht → Mail hängt am Save-Weg.     | `hocuspocus.ts:421`, `mcp/*`, `documents.update`, `v1/documents/[id]`      | MEDIUM  |
| N-5 | **Modell zu grob & intransparent.** 3 globale Kanäle + `mutedTypes`-Blocklist (nur 6/12 Typen in UI). „Email nur bei @Mention" ist nicht ausdrückbar. | `schema`, `settings/notifications/+page.svelte`                            | MEDIUM  |
| N-6 | **Kein prefs-Seeding bei Signup** → jeder Neue läuft auf impliziten Defaults; kein expliziter, sichtbarer Zustand bis zum ersten Settings-Save.       | kein Seeding gefunden                                                      | LOW     |

**Leitprinzip:** Der angezeigte Switch-Zustand MUSS exakt der effektiven Sende-Entscheidung
entsprechen. Strukturell garantiert nur durch **eine** Default-Quelle + **einen** Resolver für
UI **und** Sende-Pfad.

---

## 2. Gesperrte Entscheidungen

1. **Volle Typ×Kanal-Matrix** (statt globaler Kanäle + Mute-Blocklist).
2. **Email (und Web-Push) standardmäßig AUS für alle** — inkl. **Reset bestehender** Nutzer
   (bewusstes Opt-in; vorhandene `email=true` stammen meist aus der vorausgewählten Checkbox,
   nicht aus bewusster Wahl). In-App bleibt erhalten/AN.
3. **Cooldown + Coalescing** gegen den Autosave-Spam (kein Digest in diesem Scope).

---

## 3. Ziel-Datenmodell

`notification_preferences` bekommt eine **sparse** JSONB-Spalte `channels`; die alten Spalten
`in_app`/`email`/`web_push`/`muted_types` werden migriert und (in einem zweiten Schritt) entfernt.

```ts
// channels (sparse — nur Abweichungen vom DEFAULT_NOTIFICATION_MATRIX)
type ChannelOverrides = Partial<
	Record<NotificationType, Partial<{ inApp: boolean; email: boolean; webPush: boolean }>>
>;
```

**`DEFAULT_NOTIFICATION_MATRIX` (Code = Single Source of Truth).** Email & Web-Push **überall
`false`**, In-App `true`:

| Typ (Gruppe)                                                                   | In-App | Email | Push |
| ------------------------------------------------------------------------------ | ------ | ----- | ---- |
| `document_mentioned`, `comment_reply`, `comment_new` (Erwähnungen/Kommentare)  | ✅     | ❌    | ❌   |
| `required_document_assigned` (Pflichtlektüre)                                  | ✅     | ❌    | ❌   |
| `document_updated`, `document_published`, `collection_updated` (Dok-Aktivität) | ✅\*   | ❌    | ❌   |
| `invite_accepted`, `member_joined` (Team)                                      | ✅     | ❌    | ❌   |
| `badge_earned`, `level_up`, `streak_milestone` (Erfolge)                       | ✅     | ❌    | ❌   |

\* In-App für `document_updated` nur via Coalescing (Abschnitt 5), nie pro Autosave.

Resolver-Vertrag: `resolvePreferences(row) → vollständige Matrix`;
`isChannelEnabled(resolved, type, channel) → boolean`. **Kein `?? true` mehr** irgendwo.

---

## 4. Migration & Bestandsnutzer

1. Migration A: `channels` JSONB hinzufügen (`default '{}'::jsonb`).
2. Backfill: pro bestehender Zeile die alten Booleans/`muted_types` → Matrix übersetzen, **aber
   Email/Push hart auf `false`** (Reset, Entscheidung 2); In-App = `old.inApp && !muted(type)`.
   Sparse speichern (nur Abweichungen vom Default ablegen).
3. Migration B (Folge-Release/Schritt): alte Spalten droppen, sobald Code nur noch `channels`
   liest. Eigener Migration-Runner (`run-migrations.mjs`), keine `drizzle-kit migrate` (db/CLAUDE.md).
4. DSGVO: Löschpfad unverändert (FK-Cascade auf `user_id`).

---

## 5. Dispatch-Hygiene (behebt N-3, N-4)

1. **Trigger konsolidieren (N-4):** Doc-Update-Benachrichtigung **ausschließlich** über einen
   Event-Bus-Subscriber auf `document.updated`, emittiert zentral aus `saveDocumentContent`.
   Verstreute Route-Aufrufe (`documents.update`, `v1/documents/[id]`) entfallen → REST, v1, MCP
   verhalten sich identisch. Collab/Yjs schreibt weiterhin nicht `documents.content` → kein Doppel.
2. **Server-Cooldown (N-3):** pro `(actorId, documentId)` max. eine `document_updated`-Auslösung
   je Fenster (Default **10 Min**, konfigurierbar) via Redis-Key. Robust unabhängig vom 1s-Client.
3. **Coalescing der In-App-Zeile:** existiert eine **ungelesene** `document_updated` für
   `(recipient, documentId)`, wird deren `created_at` aktualisiert statt neu inserten (kein
   „47 ungelesene" fürs selbe Doc). Email nur, wenn im Fenster noch keine gesendet.
4. **Gleichheits-Gate:** kein Dispatch, wenn Inhalt faktisch unverändert (Hash/Length-Vergleich;
   `prevContent` wird ohnehin geladen). **Kein** roher Byte-Schwellenwert (willkürlich/gameable).

---

## 6. Single-Source-Refactor (behebt N-2)

- Neu `services/notification-defaults.ts`: `DEFAULT_NOTIFICATION_MATRIX`, `resolvePreferences`,
  `isChannelEnabled`.
- `getPreferences`, `notify`, `notifyMany` nutzen **nur** den Resolver — alle Default-Objekte /
  `?? true` entfernt.
- Settings-`load` liefert die resolvete Matrix; `action` speichert sparse.

---

## 7. UI/UX (behebt N-5; erfüllt „sichtbar")

- Settings → **Matrix**: Zeilen = Typen (gruppiert: Erwähnungen/Kommentare · Pflichtlektüre ·
  Dokument-Aktivität · Team · Erfolge), Spalten = **In-App / Email / Push**. Jede Zelle zeigt den
  **resolveten** Zustand (= exakt was gesendet wird).
- Sichtbarer Hinweis oben: „E-Mail ist standardmäßig aus — aktiviere gezielt, was du per Mail
  willst."
- **Push-Spalte** ausgegraut ohne aktive Browser-Subscription (+ Hinweis; nutzt `WebPushSection`).
- `mutedTypes`-Fieldset entfällt.
- a11y/Mobile 375px: responsive Grid/Cards, Touch-Targets ≥44px (CLAUDE.md).

---

## 8. Querschnitt (Pflicht)

- **i18n:** neue Keys in `messages/en.json` **und** `de.json`; `paraglide compile`.
- **Tests:** Resolver (Default-Merge, sparse), Sende-Gating je Typ/Kanal, Cooldown/Coalescing,
  Gleichheits-Gate, Migration-Backfill (Email-Reset), Settings-Round-trip, und ein expliziter
  Invarianten-Test „angezeigt == effektiv".
- **Security/Privacy:** Reader-Scoping/Trash-Ausschluss bleiben; kein PII in Logs; Opt-in-Mail als
  DSGVO-konformer Default dokumentiert.

---

## 9. Phasen (je grüner Commit)

| Phase | Inhalt                                                                                                                                            | Behebt        |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **1** | Schema `channels` + Migration A + Backfill (Email/Push-Reset) · `DEFAULT_NOTIFICATION_MATRIX` + Resolver · Sende-Pfad auf Single-Source umstellen | N-1, N-2, N-6 |
| **2** | Dispatch-Hygiene: Trigger-Konsolidierung + Cooldown + Coalescing + Gleichheits-Gate                                                               | N-3, N-4      |
| **3** | Matrix-UI + i18n + a11y/Mobile                                                                                                                    | N-5           |
| **4** | Migration B (alte Spalten droppen) · Pipeline grün · Doc-Finalisierung                                                                            | Aufräumen     |

**Umsetzungsstand (2026-06-20):** Phasen 1–3 + N-4 **erledigt & committet** auf `dev`
(`f8a5b3d`, `06181df`, `69e9a86`, `5cee300`, `548ff95`). Volle Test-Suite grün (1707 passed),
`yarn lint` inkl. aller Gates grün, svelte-check 0. **Migration B (Spalten-Drop) NICHT in dieser
Release** — siehe §11.

**Abnahme-Kriterium je Phase:** `yarn lint` (inkl. aller Gates), `yarn check` 0 Errors,
betroffene Tests grün; Invariante „Switch == Sende-Entscheidung" testgesichert.

---

## 10. Restrisiken

- **Reset überrascht bewusste Mail-Opt-in-Nutzer** (wenige, Beta) → bewusst akzeptiert (Entsch. 2);
  ggf. einmalige In-App-Info „E-Mail-Benachrichtigungen wurden zurückgesetzt".
- **Cooldown-Fenster zu lang** könnte echte zweite Änderung verschlucken → Coalescing fängt In-App
  ab; Fenster konservativ (10 Min) + konfigurierbar.
- **Zwei-Schritt-Spaltendrop**: zwischen Migration A und B muss der Code beide Zustände lesen
  können (Backfill macht `channels` autoritativ; alte Spalten nur noch Altlast bis B).

---

## 11. Migration B (Spalten-Drop) — bewusst auf die Folge-Release vertagt

Die alten Spalten `in_app`/`email`/`web_push`/`muted_types` werden in dieser Release **nicht**
gedroppt. Grund (Expand-Contract / Zero-Downtime):

- Der aktuell auf `main` **live deployte** Stand liest diese Spalten noch (Pre-Redesign-Code).
- Coolify macht ein Rolling-Update: im Deploy-Fenster laufen kurz **alter Container (liest alte
  Spalten) + neues Schema** parallel. Würde dieselbe Release die Spalten droppen, würfe der alte
  Container `column does not exist`, bis der neue übernimmt.
- Daher: **Release 1 (diese)** = `channels` + Backfill (0089) + ausschließlich `channels`-lesender
  Code. **Release 2 (Folge)** = `DROP COLUMN` (Migration `0090`) + Entfernen der Felder aus
  `schema/notifications.ts` + Streichen des `muted_types`-Eintrags in `scripts/lib/expected-tables.mjs`.

Voraussetzung für Release 2: Release 1 ist überall live (kein Container mehr, der die Alt-Spalten
liest). Verifiziert: `grep -rE "notificationPreferences\.(inApp|email|webPush|mutedTypes)" src`
ist im App-Code bereits leer — nur Schema-Definition + Migrations-Drift-Liste verweisen noch
darauf. Bis dahin sind die Spalten tote, harmlose Altlast (Lese-/Schreibpfad nutzt nur `channels`).

**Erledigt (2026-06-20, Release 2):** Migration `0090_drop_notification_legacy_columns` droppt
`in_app`/`email`/`web_push`/`muted_types`; Felder aus `schema/notifications.ts` entfernt;
`muted_types`-Eintrag aus `scripts/lib/expected-tables.mjs` gestrichen. Volle Suite grün (1707),
alle Gates grün, svelte-check 0. Der Legacy-Shim (`getPreferences`/`updatePreferences`/
`resolvedToLegacy`/`legacyFormToOverrides`) bleibt — er liest/schreibt nur noch `channels` und
dient `createNotification` + der partiellen Pref-API; nicht an die gedroppten Spalten gebunden.
