#!/usr/bin/env node
/**
 * Generates a fresh VAPID key pair and prints the values in `.env`-friendly
 * form. Run once per environment, paste the output into your `.env` (or set
 * the values via your secrets manager), then restart the app.
 *
 *   node scripts/generate-vapid-keys.mjs
 *
 * VAPID keys identify the application server towards push services (Mozilla,
 * Google, Apple). Rotating them invalidates ALL existing browser
 * subscriptions — users will have to re-enable Web Push in their settings.
 */
import { generateVAPIDKeys } from 'web-push';

const keys = generateVAPIDKeys();

console.log('# Add the following to your .env (do NOT commit the private key):');
console.log('');
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
console.log('VAPID_SUBJECT=mailto:admin@your-domain.example');
console.log('');
console.log('# Public key may be exposed to the browser; private key is server-only.');
