# Smoke-Test — Phase 2: Identity-Takeover-Kette (Audit Round 3, Cluster 2)

**Datum angelegt:** 2026-06-10
**Deckt ab:** die 3 Cluster-2-Commits (`bf1cd8d`, `3918b5e`, `45f9556`) — SSO-Membership-Check, Invite-Reassign-Guard, Cross-Team-Domain-Konflikt.
**Findings:** A3-H-1 (SSO-Takeover), A3-H-3 (Invite-Move), A3-H-2 (Domain-Squatting, interim).
**Ziel:** Ein Account/Team kann nicht durch SSO, Einladung oder Domain-Beanspruchung in ein fremdes Team „gezogen" werden — während die normalen Flows weiter funktionieren.

> **Voraussetzung:** Diese Tests brauchen **zwei getrennte Teams** (zwei Accounts/Anmeldungen). Im Single-Team-Modell gehört jeder Nutzer zu genau einem Team.

---

## A. A3-H-3 — Invite verschiebt keinen Fremd-Team-Nutzer (am einfachsten testbar)

| #   | Schritt                                                                                              | Erwartet                                                                                 | OK? |
| --- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --- |
| A1  | **Setup:** Nutzer `bob@…` gehört zu **Team B**. Als Admin von **Team A** `bob@…` in Team A einladen. | Einladung wird erstellt (Bob ist nicht in Team A)                                        | ☐   |
| A2  | Bob nimmt die Team-A-Einladung an.                                                                   | **Fehlschlag mit Konflikt-Meldung** („…already belongs to another team…"), **kein** 500. | ☐   |
| A3  | Danach: Bobs Account prüfen.                                                                         | Bob ist **weiterhin in Team B** (nicht verschoben).                                      | ☐   |

**Nicht-Regression:**

| #   | Schritt                                                                 | Erwartet                                     | OK? |
| --- | ----------------------------------------------------------------------- | -------------------------------------------- | --- |
| A4  | Eine **neue** E-Mail (noch kein Account) in Team A einladen → annehmen. | Funktioniert: neuer Nutzer landet in Team A. | ☐   |
| A5  | Eine bereits-zu-Team-A-gehörende E-Mail erneut einladen → annehmen.     | Funktioniert (idempotent, kein Konflikt).    | ☐   |

---

## B. A3-H-2 — Cross-Team-Domain-Konflikt (braucht IdP-Config-Zugriff in beiden Teams)

| #   | Schritt                                                                                                   | Erwartet                                                    | OK? |
| --- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --- |
| B1  | Als Admin von **Team A** einen Identity Provider mit `allowedDomains = ['firma-x.de']` anlegen/speichern. | Wird gespeichert.                                           | ☐   |
| B2  | Als Admin von **Team B** einen IdP mit derselben Domain `firma-x.de` (auch Groß/Klein) anlegen.           | **Fehler:** „Domain … is already claimed by another team…". | ☐   |
| B3  | Team B mit einer **anderen** Domain (`firma-y.de`).                                                       | Wird gespeichert.                                           | ☐   |

---

## C. A3-H-1 — SSO lehnt Fremd-Team-Anmeldung ab (braucht echten per-Team-IdP)

Nur testbar, wenn ein **per-Team-OIDC/SAML-Provider** eingerichtet ist. Aufwändigster Test.

| #   | Schritt                                                                                                                           | Erwartet                                                                                    | OK? |
| --- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --- |
| C1  | Team A hat einen IdP. Ein Nutzer, der **bereits zu Team B** gehört, meldet sich über Team A's IdP an (E-Mail des Team-B-Nutzers). | Anmeldung **abgelehnt** → Redirect `/login?error=account_team_mismatch`, **keine** Session. | ☐   |

**Nicht-Regression:**

| #   | Schritt                                                                                   | Erwartet                                    | OK? |
| --- | ----------------------------------------------------------------------------------------- | ------------------------------------------- | --- |
| C2  | Ein **neuer** (teamloser) Nutzer der erlaubten Domain meldet sich über den Team-A-IdP an. | Funktioniert: wird Team A zugeordnet (JIT). | ☐   |
| C3  | Ein **bestehender** Team-A-Nutzer meldet sich über den Team-A-IdP an.                     | Funktioniert normal.                        | ☐   |

---

## Hinweise

- **A3-H-1 (SSO)** hat keinen automatisierten Handler-Flow-Test (ein voll-signierter SAML/OIDC-Flow-Harness wäre unverhältnismäßig); die Membership-Check-Logik ist ein 3-Zeilen-DB-Vergleich, die Assertion-Validierung ist separat getestet (`acs-validation.test.ts`). Daher ist C der wichtigste manuelle Check.
- **A3-H-2 voll:** Der hier getestete Konflikt-Check verhindert nur die Kollision, **nicht** das erstmalige Squatten einer fremden, ungebundenen Domain. Der volle Ownership-Nachweis ist als Folge-Feature dokumentiert (`internal/domain-ownership-followup.md`).

---

## Ergebnis

- [ ] **A (Invite)** bestanden
- [ ] **B (Domain-Konflikt)** bestanden
- [ ] **C (SSO)** bestanden _(falls IdP eingerichtet)_

→ Alle anwendbaren grün = **Cluster 2 live bestätigt.**
