# AI-Provider & SSRF-sicherer Outbound

> Gilt für `src/lib/server/ai/**` (Chat, Bild-Generierung, Smart Actions). Provider:
> anthropic, openai-compat, google, replicate. Quelle: `ai/outbound.ts`. Audit-Bezug: M-3.

## SSRF: kein bares `fetch()` gegen Provider-URLs — niemals

Provider-Base-URLs sind oft **user-konfigurierbar**. Eine Validierung beim Speichern reicht
nicht (TOCTOU / DNS-Rebinding zwischen Save und Call → Exfiltration des Tenant-API-Keys an
interne Hosts oder Cloud-Metadata-Endpunkte).

**Jeder** ausgehende Provider-Request läuft über `aiProviderFetch()` (→ `safeOutboundFetch`,
DNS-Resolve + Pinning auf validierte öffentliche IP, `redirect: 'error'`). Nie den Validator
mit einem nackten `fetch()` paaren.

```typescript
import { aiProviderFetch, AI_REQUEST_TIMEOUT_MS, AI_STREAM_TIMEOUT_MS } from './outbound';

const res = await aiProviderFetch(url, init, {
	timeoutMs: streaming ? AI_STREAM_TIMEOUT_MS : AI_REQUEST_TIMEOUT_MS,
	signal, // Client-Disconnect / Generierungs-Cap weiterreichen
});
```

- **`allowLocalNetwork: true` nur** für vertrauenswürdige lokale Integrationen (self-hosted
  Ollama). **Nie** für openai/openrouter/custom/replicate — deren Hosts sind öffentlich und
  angreifer-kontrollierbar und bleiben strikt SSRF-gated.
- `SsrfError` wird in eine generische, nicht-leaky Meldung übersetzt — blockierte interne
  Ziele dürfen nicht über Fehlermeldungen enumerierbar sein. Nicht „aufbohren".

## Timeouts

- Non-Streaming: `AI_REQUEST_TIMEOUT_MS` (120 s).
- Streaming-Chat: `AI_STREAM_TIMEOUT_MS` (10 min, absolute Obergrenze — nicht idle-basiert).
- `signal` für Client-Disconnect/Gesamt-Cap immer durchreichen.

## Capability-Gate

AI-Features hängen an der Capability `ai.use` (Kosten-Kontroll-Gate, F-08-005): Admins können
sie einer Gruppe entziehen, ohne die team-weite AI-Konfiguration (`settings.ai`) abzuschalten.
→ siehe `policies/CLAUDE.md`.

## Keys & Secrets

Provider-Keys sind Tenant-Secrets — nie loggen, nie in Fehlermeldungen. Verschlüsselt at rest
über die Crypto-Schicht; Config-Zugriff nur über `config.ts`.
