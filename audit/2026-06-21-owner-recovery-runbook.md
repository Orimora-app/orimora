# Runbook: Team-Owner-Recovery (Ops)

- **Datum:** 2026-06-21
- **Bezug:** `audit/2026-06-21-owner-protection-design.md` (Entscheidung §8.1 — Recovery ist
  bewusst KEIN In-App-Pfad, um Re-Eskalation durch legacy-mehrfache System-Admins zu verhindern).

## Wann

Der Team-Eigentümer (`teams.owner_user_id`) ist dauerhaft unzugänglich (Konto verloren,
Person ausgeschieden, kompromittiert) und es gibt **keinen** Owner mehr, der das Eigentum
in-app übertragen kann (`Settings → Team → Eigentum übertragen`).

> Normalfall zuerst prüfen: Kann der aktuelle Owner sich noch einloggen? Dann **kein** Ops-
> Eingriff — Eigentum in-app übertragen. Der Ops-Pfad ist nur für den echten Verlust.

## Voraussetzung

Direkter DB-Zugriff (psql) auf die Produktionsdatenbank. Zwei-Personen-Prinzip empfohlen;
den Vorgang im Betriebs-Logbuch festhalten (es gibt keinen App-Audit-Eintrag für den
DB-Eingriff selbst).

## Schritte

1. Team und Kandidaten ermitteln (neuer Owner muss aktiver Admin desselben Teams sein):

    ```sql
    -- Aktueller Owner:
    SELECT id, name, owner_user_id FROM teams WHERE id = '<TEAM_ID>';

    -- Geeignete neue Owner (System-Admins, nicht suspendiert):
    SELECT id, email, is_system_admin, suspended_at
    FROM users
    WHERE team_id = '<TEAM_ID>' AND suspended_at IS NULL AND is_system_admin = true;
    ```

2. Eigentum umsetzen und den neuen Owner als lockout-sicheren System-Admin verankern
   (eine Transaktion):

    ```sql
    BEGIN;
    UPDATE users SET is_system_admin = true, updated_at = now()
      WHERE id = '<NEW_OWNER_USER_ID>' AND team_id = '<TEAM_ID>';
    UPDATE teams SET owner_user_id = '<NEW_OWNER_USER_ID>', updated_at = now()
      WHERE id = '<TEAM_ID>';
    COMMIT;
    ```

3. Verifizieren:

    ```sql
    SELECT owner_user_id FROM teams WHERE id = '<TEAM_ID>';  -- == NEW_OWNER_USER_ID
    ```

4. Den neuen Owner informieren; im Betriebs-Logbuch dokumentieren (wer, wann, warum).

## Sicherheitshinweise

- `owner_user_id` **nie auf NULL** setzen — ein Team ohne Owner verliert seinen geschützten
  Principal (der Last-Admin-Guard bleibt zwar aktiv, aber niemand ist mehr unentfernbar).
- Den neuen Owner sorgfältig wählen — dieser Schritt umgeht bewusst die In-App-Schutzkette.
- Falls der alte Owner kompromittiert war: dessen Sessions/API-Keys separat widerrufen und
  ggf. via App suspendieren (nach dem Umsetzen ist der alte Owner ein normaler, suspendierbarer
  Admin).
