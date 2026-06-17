# Smoke-Test — Phase 4: SCIM-Eskalation + MFA/Step-up (Audit Round 3, Cluster 4)

**Datum angelegt:** 2026-06-10
**Deckt ab:** die 4 Cluster-4-Commits (`d11ad52`, `060c09e`, `f61322d`, `7c9d6e7`).
**Findings:** A3-H-6 (privilegierter Gruppen-Grant), A3-M-5/6/7/8 (Step-up), A3-M-10 (Last-Admin), A3-M-3 (Social-SSO-MFA), A3-M-9 (Passkey-Enumeration).

> **Voraussetzung:** Ein Admin + ein zweites Mitglied. Für die Step-up-Tests muss der Tester einen **starken Faktor** (TOTP oder Passkey) enrolliert haben — sonst greift der Soft-Gate nicht (no-factor = pass).

---

## A. A3-M-10 — Letzter Admin nicht sperrbar

| #   | Schritt                                                                             | Erwartet                                                       | OK? |
| --- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------- | --- |
| A1  | Als einziger Admin: versuche, **dich selbst** (oder den einzigen Admin) zu sperren. | **Abgelehnt** (422, „Cannot suspend the last administrator…"). | ☐   |
| A2  | Einen **zweiten** Admin ernennen, dann den ersten Admin sperren.                    | Funktioniert (ein Admin bleibt).                               | ☐   |

## B. A3-H-6 — Privilegierte Gruppen nur mit Admin + Step-up

| #   | Schritt                                                                                                 | Erwartet                                             | OK? |
| --- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | --- |
| B1  | Eine **Custom-Gruppe** anlegen und ihr eine Admin-Capability geben (z. B. `group.manage`/`settings.*`). | —                                                    | ☐   |
| B2  | Als **Nicht-Admin** mit `member.manage_groups` jemanden in diese Gruppe aufnehmen.                      | **Abgelehnt** (403 — nur Admin).                     | ☐   |
| B3  | Als Admin (mit Faktor) jemanden in die Gruppe aufnehmen.                                                | **Step-up-Re-Auth** wird verlangt, dann erfolgreich. | ☐   |
| B4  | _(SCIM)_ Per SCIM-PATCH ein Mitglied zu dieser privilegierten Gruppe hinzufügen.                        | **Abgelehnt** (403). Entfernen bleibt erlaubt.       | ☐   |

## C. A3-M-5/6/7/8 — Step-up auf sensible Aktionen (Tester mit Faktor)

| #   | Aktion                                                                | Erwartet                                       | OK? |
| --- | --------------------------------------------------------------------- | ---------------------------------------------- | --- |
| C1  | Neue **Passkey registrieren**                                         | Step-up-Re-Auth verlangt.                      | ☐   |
| C2  | **Passkey löschen**                                                   | Step-up-Re-Auth verlangt.                      | ☐   |
| C3  | **E-Mail-Adresse ändern** (Settings)                                  | Step-up-Re-Auth verlangt.                      | ☐   |
| C4  | **Rolle ändern** via `users.updateRole` (deprecated)                  | Step-up-Re-Auth verlangt.                      | ☐   |
| C5  | _(Nicht-Regression)_ Tester **ohne** Faktor macht dieselben Aktionen. | Kein Step-up (Soft-Gate), funktioniert normal. | ☐   |

## D. A3-M-3 — Social-SSO nicht MFA-befreit

| #   | Schritt                                                                                               | Erwartet                                                      | OK? |
| --- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | --- |
| D1  | Team auf **enforce MFA** stellen. Per **Google/Microsoft** einloggen, Nutzer **ohne** lokalen Faktor. | Wird zur **Faktor-Enrollment** gegated (nicht durchgelassen). | ☐   |
| D2  | _(Nicht-Regression)_ Per **Org-OIDC/SAML** (per-Team-IdP) einloggen.                                  | Bleibt MFA-**befreit** (Delegation an Org-IdP).               | ☐   |

---

## Nicht (einfach) per UI testbar

- **A3-M-9 (Passkey-Enumeration):** Response-Shape von `passkeys.authOptions` ist jetzt für existente/nicht-existente E-Mails identisch (Decoy-Credential). Nur via API-Inspektion prüfbar.

## Zurückgestellt (dokumentiert)

- **A3-M-11 (SCIM-Audit-Logs):** Forensik/Compliance — erfordert zuerst `actorId: string | null` im Audit-System (SCIM hat keinen menschlichen Actor) + Logging in ~9 SCIM-Mutationen. Als Folge-Item offen; kein Exploit.

---

## Ergebnis

- [ ] **A (Last-Admin)** · [ ] **B (Gruppen-Grant)** · [ ] **C (Step-up)** · [ ] **D (Social-SSO-MFA)**

→ Alle anwendbaren grün = **Cluster 4 live bestätigt.**
