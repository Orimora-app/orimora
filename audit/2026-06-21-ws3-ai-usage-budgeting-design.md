# Design-Doc (Backlog): WS3 — AI-Usage-Metering, Budgets & Superadmin

- **Datum:** 2026-06-21
- **Branch:** n/a (Konzept)
- **Status:** **BACKLOG — bewusst NICHT priorisiert.** Dieses Doc schärft die Idee und hält die
  Architektur fest; es ist kein Umsetzungsauftrag. Vor einer Umsetzung: eigenes Threat-Model +
  Sign-off (Regel: sicherheits-/kostenkritisch).
- **Auslöser:** Feature-Überlegung zu BYOK im Teamkontext (pro Team vs. pro User) und fehlender
  Kosten-/Verbrauchskontrolle.
- **Format:** Finding-IDs `WS3-*` (im Code referenzierbar), konsistent mit `audit/`-Konvention.

---

## 1. Befunde (Ist-Zustand, am Code verifiziert)

| ID    | Befund                                                                                                                                                                                                                                                                     | Ort                                           | Schwere                |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------- |
| WS3-1 | **Kein Usage-/Token-Tracking.** Keine Tabelle, keine Metrik, kein Log für AI-Verbrauch pro User/Team. „Wie viele Tokens hat Team X verbraucht?" ist nicht beantwortbar.                                                                                                    | kein `ai_usage`-Schema                        | HIGH (für das Feature) |
| WS3-2 | **BYOK ist pro Team, nicht pro User.** `team_llm_configs` ist auf `teamId` gekeyt (`encryptedApiKey`, kein `userId`). Alle Mitglieder teilen sich die Team-Keys/Provider; ein Team kann mehrere Configs haben (`kind` = `text`/`image`, `isDefault`).                      | `db/schema/llm-configs.ts:66-118`             | INFO                   |
| WS3-3 | **Nur grobes Request-Rate-Limit.** `ai.chat` limitiert 20 Requests/Min pro User — Missbrauchsbremse, **keine** Token-/Kostenkontrolle. Bildgenerierung separat.                                                                                                            | `routes/api/ai.chat/+server.ts:13-14,103-116` | MEDIUM                 |
| WS3-4 | **Usage wird an der Provider-Schicht verworfen.** Kein Provider-Adapter liest `usage`/`input_tokens`/`output_tokens` aus dem Stream. Die Daten sind verfügbar (Anthropic `message_start`/`message_delta`, OpenAI `usage` mit `stream_options`), werden aber nicht erfasst. | `src/lib/server/ai/*` (kein `usage`-Handling) | HIGH (Enabler)         |
| WS3-5 | **Kein Superadmin/Instance-Konzept.** `isSystemAdmin` ist team-scoped und ohne UI/Hierarchie; kein instanzweiter Owner, keine team-übergreifende Sicht.                                                                                                                    | `users.isSystemAdmin`, kein Instance-Layer    | MEDIUM                 |

**Zwei AI-Flächen** (Einhängepunkte): `routes/api/ai.chat` (Text) und `routes/api/ai.images.generate` (Bild).

---

## 2. Interim-Best-Practice (heute, OHNE Bau)

Da ein Key team-weit gilt, verlagert man Kontrolle an Provider/Gateway:

1. **Spend-Limit am Provider auf dem Key** (Anthropic Workspace-/Spend-Limits, OpenAI Project-/Usage-Limits, OpenRouter Credit-/Per-Key-Limits).
2. **Gateway als BYOK-Endpoint** — Orimora unterstützt `openrouter` und `custom` Provider mit `baseUrl` (`llm-configs.ts:82-86`). Team-Config auf **OpenRouter** oder self-hosted **LiteLLM-Proxy** zeigen → Per-Key-Budgets, Rate-Limits, Usage-Dashboards, Model-Allowlists, Spend-Caps.
3. **Per-Team-Kostentrennung ist bereits da** (Keys sind team-scoped → eigener Key pro Team).

**Grenze:** Per-User-Attribution innerhalb eines Teams ist heute unmöglich (Provider sieht einen Team-Key; Orimora sendet keinen Per-User-Identifier). Das ist genau die Lücke, die WS3 schließen würde.

---

## 3. Ziele / Use-Cases

- **Sichtbarkeit:** Verbrauch pro Team und pro User (Tokens, geschätzte Kosten, nach Modell/Provider).
- **Kontrolle:** Budgets pro Team **und** pro User (Token- oder €-Cap) mit Enforcement.
- **Governance:** Superadmin/Instance-Owner, der team-übergreifend Budgets setzt und Verbrauch sieht.

---

## 4. Ziel-Design in Stufen (inkrementell, je eigenständig wertvoll)

### Stufe 1 — Metering & Sichtbarkeit (Fundament, kein Enforcement)

- **WS3-4 zuerst:** Provider-Adapter (`src/lib/server/ai/*`) so erweitern, dass sie am Stream-Ende ein `usage`-Objekt zurückgeben (`inputTokens`, `outputTokens`, ggf. `cachedTokens`); für Bild analog (Anzahl/…). **Eine** Stelle pro Provider, einheitliches `UsageResult`-Interface (SoC).
- **Neue Tabelle `ai_usage`** (append-only, partitionierbar): `id, teamId, userId, provider, model, kind, inputTokens, outputTokens, estimatedCostMicros?, createdAt`. Index auf `(teamId, createdAt)` und `(userId, createdAt)`.
- **Metering-Service** (`services/ai-usage.ts`): `recordUsage(...)` (nach jedem Call, best-effort, nie den AI-Response blockieren) + Aggregations-Reads (Team/User × Zeitraum).
- **Team-Dashboard** unter `Settings → Admin` (Capability-gated): Verbrauch je User/Modell/Zeitraum.
- **Privacy/DSGVO:** `ai_usage` referenziert `userId` → in Export- und Lösch-/Anonymisierungspfade aufnehmen (analog bestehender PII-Felder). Es werden **nur Metadaten** (Tokenzahlen), **keine Prompt-Inhalte** gespeichert (Datenminimierung).

### Stufe 2 — Budgets & Enforcement

- **Budget-Modell:** pro Team (Hard-Cap) und optional pro User (Soft-Cap im Team-Cap) — bewusst gespiegelt am bestehenden **Storage-Quota-Muster** (`services/storage-quota.ts`, „notice-then-block"). Reset-Fenster (täglich/monatlich) + Zähler.
- **Pre-Call-Guard** an beiden AI-Flächen: vor dem Call prüfen, ob Budget erschöpft → blocken/warnen; nach dem Call verbuchen. Fail-closed bei Cost-Bound-Endpunkten (analog `failClosed` im Rate-Limiter).
- **Einheit:** Tokens **oder** € (siehe Offene Entscheidungen). €-Budgets brauchen eine **Cost-Mapping-Tabelle** (Provider/Modell → Preis pro M-Token) — pflegebedürftig; Tokens sind pflegearm, aber für Nutzer weniger greifbar.
- **Capability-Gating:** `ai.use` bleibt; neu z. B. `ai.budget.manage` (Admin) und `ai.usage.view`.

### Stufe 3 — Superadmin / Instance-Governance

- **Instanz-Owner-Konzept** (verwandt mit WS2-Owner, aber instanzweit) + UI: team-übergreifende Verbrauchssicht, instanzweite Default-Budgets, Override pro Team.
- Lohnt v. a. bei **geteilten Keys** oder **vielen Teams** unter einem Betreiber. Bei reinem Per-Team-BYOK reicht oft Stufe 1–2.

---

## 5. Architektur-Leitplanken

- **SoC:** Usage-Capture in der Provider-Schicht (einheitliches `UsageResult`), Verbuchung/Aggregation im Metering-Service, Enforcement im Budget-Guard, Cost-Mapping als eigene Tabelle. Routen bleiben dünn.
- **DRY:** **Ein** Budget-Guard, aufgerufen von beiden AI-Flächen (Text + Bild) — kein Copy-Paste. Wiederverwendung des Notice-then-block-Musters von Storage-Quota.
- **Writes** auf neue bewachte Tabellen über Repositories (Repo-Boundary-Gate). Aggregations-Reads dürfen im Service stehen.
- **Best-effort-Metering:** Verbuchung darf den AI-Response nie blockieren (Logging statt Hard-Fail); Enforcement ist der getrennte, fail-closed Pre-Call-Pfad.

---

## 6. Offene Entscheidungen (vor Umsetzung zu klären)

1. **Budget-Einheit:** Tokens (pflegearm) vs. € (greifbarer, braucht Cost-Mapping + Pflege) vs. beides. **Zentral für „pauschal über alle Provider einstellbar" — siehe §8.**
2. **Granularität:** nur Team-Budget, oder auch Per-User-Budget im Team? (Per-User ist der eigentliche Mehrwert ggü. Provider-Limits.)
3. **Reset-Fenster:** täglich / monatlich / rollierend; Verhalten bei Erschöpfung (hart blocken vs. degradieren auf billigeres Modell).
4. **Superadmin-Scope:** nur Sicht, oder auch instanzweite Budgets/Overrides? (Re-Eskalations-Risiko wie bei WS2 bedenken.)
5. **Bild-Kosten:** Tokens passen nicht — eigene Einheit (Bilder/Auflösung) für `kind='image'`.
6. **Gateway-First?** Alternativ statt nativem Metering offiziell ein Gateway (LiteLLM/OpenRouter) empfehlen und Orimora nur einen **Per-User-Tag** mitschicken lassen (kleiner Bau, lagert Metering/Budget aus). Trade-off: weniger In-App-Integration.

---

## 7. Arbeitspakete (unverbindlich, Backlog)

- **W1** — Provider-Usage-Capture (`UsageResult`) an allen Adaptern (Enabler).
- **W2** — `ai_usage`-Schema + Metering-Service + DSGVO-Pfade.
- **W3** — Team/Admin-Usage-Dashboard (Stufe 1 abgeschlossen).
- **W4** — Budget-Modell + Pre-Call-Guard (Stufe 2).
- **W5** — Cost-Mapping (optional, für €-Budgets).
- **W6** — Superadmin/Instance-Layer (Stufe 3).

**Empfehlung:** Solange WS3 nicht priorisiert ist, die **Interim-Best-Practice (§2)** fahren — Provider-/Gateway-Limits geben heute schon Per-Team-Kostenkontrolle ohne Bau.

---

## 8. Provider-/Modell-Nachfragen: FLUX, Fal, OpenCode (Triage & WS3-Bezug)

Erste Nachfragen nach **FLUX**, **Fal** und **OpenCode**. Diese berühren **zwei getrennte Achsen**: Provider-/Modell-**Erweiterbarkeit** (eigene, kleine Arbeit) und **WS3** (Verbrauch/Budget, dieses Ticket). Wichtig vorweg: **Einen Provider hinzuzufügen ist NICHT WS3** — aber heterogene Provider (Text vs. Bild vs. später Video/Audio) zahlen sehr wohl auf das **Kosten-Einheiten-Problem** von WS3 ein (s. u.).

### Triage (am Code geprüft)

| Nachfrage        | Was es ist                                                                                                                                                                                                 | Heute abbildbar?                                                                                                                                                                                                                                                                  | Nachrüstung                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **FLUX**         | Bildmodell (Black Forest Labs)                                                                                                                                                                             | **Ja, weitgehend per Config** über den vorhandenen `replicate`-Image-Provider (`kind=image`, `model=<flux-slug-oder-version>`, Replicate-Key). Der Adapter akzeptiert Slug **oder** Version-Hash (`image-replicate.ts:73-80`).                                                    | **Caveat:** Der Adapter-Input ist aktuell auf ein Modell zugeschnitten (Seedream-Aspect-Ratios); FLUX nutzt teils andere Input-Felder (`aspect_ratio`/`output_format`) → ggf. **kleiner Input-Mapping-Tweak** in `image-replicate.ts`. FLUX ist zudem über Fal/Together verfügbar.                                                                                                                                                                                                                                                                                                                                              |
| **Fal (fal.ai)** | Inferenz-Plattform (hostet FLUX + Bild/Video/Audio)                                                                                                                                                        | **Nein.** `IMAGE_PROVIDERS = openai, replicate`; `custom` ist **text-only**. Kein Fal-Adapter, kein Dispatch-Case.                                                                                                                                                                | **Neuer Provider:** Enum (`AI_PROVIDERS`/`IMAGE_PROVIDERS`) + `image-fal.ts` (Fal-Queue-API: submit→poll) + Dispatch-Case in `ai.images.generate` (`switch (cfg.provider)`). Aufwand ≈ ein Adapter, analog `image-replicate.ts`.                                                                                                                                                                                                                                                                                                                                                                                                |
| **OpenCode**     | Zwei Gesichter: (a) Open-Source-**Coding-Agent** (MCP-Client); (b) **OpenCode Zen** — ein OpenAI-kompatibler **Modell-Gateway** (DeepSeek, MiniMax, GLM, Kimi, Grok …) unter `https://opencode.ai/zen/v1`. | (a) **Ja, heute** über Orimoras **MCP-Server** (`teams.mcpEnabled`, `/api/mcp` + OAuth). (b) **Strukturell config-only** über den `custom`-Text-Provider: `baseUrl=https://opencode.ai/zen/v1` (Adapter hängt `/chat/completions` an), `model=<zen-id>`, Bearer-Key, `kind=text`. | (b) **Offizielle Doku spezifiziert NICHT** Streaming-SSE-Format, `usage`-Reporting, `max_tokens`/`temperature`, Auth-Header → **vor Produktivnutzung mit einem echten Streaming-Call testen** (`testOpenAICompatConnection` deckt nur non-streaming ab; Orimora braucht `choices[].delta.content` + `[DONE]`). **Datenschutz (entscheidend):** Zen behält Requests **30 Tage**; **Free-Modelle dürfen zum Training genutzt werden** → für ein Dokumenten-/Wissensprodukt ein DSGVO-/Vertraulichkeits-Showstopper ohne DPA/Tier-Klärung. Outbound via `safeOutboundFetch` (SSRF), `baseUrl` admin-konfiguriert = Trust-Boundary. |

> **Prinzip:** **Jeder echte OpenAI-Chat-kompatible Gateway** (OpenRouter, OpenCode-Gateway, LiteLLM, Together, Groq …) ist in Orimora **config-only** über `custom`/`openrouter` für `kind=text` — **kein Code**. Der Aufwand steckt nicht in der Anbindung, sondern in **(1) Kompatibilitäts-Validierung** (Streaming/Tool-Calls/usage) und **(2) Datenschutz-Bewertung** der durchgeleiteten Inhalte. Bild/Media-Provider (Fal, …) sind davon ausgenommen — die brauchen je einen Adapter.

### Bezug zu WS3 (und „Verbrauch/Quota pauschal einstellbar?")

- **Provider hinzufügen ≠ WS3.** Das ist eine eigene, kleine **Provider-Erweiterbarkeits**-Arbeit: Text über OpenAI-kompatibel/`custom`/`openrouter` ist meist **config-only**; jeder neue **Bild-/Media-Provider** braucht **einen Adapter** + Enum + Dispatch-Case.
- **Aber Heterogenität prägt WS3 direkt:** Text rechnet in **Tokens**, Bild in **Bildern/Megapixeln**, Video/Audio in **Sekunden**. Ein **Token-Budget ist NICHT „pauschal"** — es deckt nur Text.
- **Damit Verbrauch/Quota „pauschal einstellbar" ist** (ein Cap über alle Provider-Typen), muss das Budget auf **Kosten (€) normalisiert** werden — d. h. die **Cost-Mapping-Tabelle** (Provider/Modell/Einheit → Preis) ist hier der Hebel, nicht optional. Trade-off: € ist pauschal + provider-agnostisch, aber pflegebedürftig (Preise aktuell halten); Tokens sind pflegearm, aber text-only.
- **Fazit:** Ja — weitere Modell-/Provider-Nachfragen „zahlen auf WS3 ein", aber primär auf die **Kosten-Einheiten-Entscheidung** (§6.1/§6.5). Erwartet ihr heterogene Provider (Bild/Video), spricht das klar für **€-normalisierte Budgets** als die „pauschale" Stellgröße. Die reine Anbindung (FLUX/Fal/OpenCode) ist davon **unabhängig** und jederzeit ohne WS3 möglich.
