# Gamification

> Gilt für `src/lib/gamification/**` (sowie `points/`, `badges/`). Übersetzt aus
> `.cursor/rules/gamification.mdc`.

## Architektur

- Event-getrieben: Dokument-Events → Points-Berechnung (kein Webhook-Umweg). Hängt am
  Event-Bus / Subscribers (`server/event-bus.ts`, `server/subscribers/`) — Points werden in
  einem Subscriber berechnet, nicht inline im Request-Handler.
- Ursprung: aus der ehemals eigenständigen `gameability/`-App integriert (nur historischer
  Kontext; die Logik lebt jetzt in `src/lib/server/gamification/`).
- YAML-Konfiguration für Points/Badges (`config/points.yaml`, `config/badges.yaml`).
- Config-Cache mit TTL (5 Min).

## Points-Regeln

- Punkte pro Event-Typ (configurable), Cooldown pro Event+Dokument (configurable),
  Tageslimit (0 = unbegrenzt), Streak-Bonus (Tage → Zusatzpunkte), Ablaufdatum
  (`expires_at`).

## Badge-Conditions (drei Typen)

```yaml
condition: { type: count, event: documents.create, value: 10 }   # Anzahl Event-Typ
condition: { type: streak, days: 7 }                             # aufeinanderfolgende Tage
condition: { type: special, check: night_docs, value: 10 }      # benutzerdefiniert
```

## DB-Schema

- `points`: user_id, event_type, points, metadata (JSONB), expires_at
- `user_badges`: user_id, badge_id, earned_at (unique constraint)
- `notifications`: type='badge' für Badge-Benachrichtigungen

## Kein Betrug

- Server-seitige Validierung (nie Client vertrauen); Cooldowns gegen Spam; Tageslimit
  begrenzt Farming.
