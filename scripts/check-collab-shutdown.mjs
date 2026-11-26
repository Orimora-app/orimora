#!/usr/bin/env node
/**
 * Release check for design v3, §12 P7: a SIGTERM to the real `server.js`
 * stores what an editor typed before the store delay ran out.
 *
 * Starts the built server (`yarn build` first), signs in with a one-time link,
 * types into a new document through the real editor, sends SIGTERM within
 * the store delay, waits for the process to exit, starts it again and reads
 * the document back. Exits 1 if the text is missing or the shutdown hangs.
 *
 * Needs the database and Redis of `.env`, and a free port (default 5173; the
 * one-time link must point to it). Run it against a development database only.
 *
 *   node scripts/check-collab-shutdown.mjs --login-url "<one-time sign-in link>"
 *
 * Environment: PW_EXE, a Chromium executable, when Playwright's own browser is
 * not installed.
 */
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

const { values } = parseArgs({
	options: {
		'login-url': { type: 'string' },
		port: { type: 'string', default: '5173' },
		'max-shutdown-ms': { type: 'string', default: '20000' },
	},
});
const loginUrl = values['login-url'];
if (!loginUrl) {
	console.error('Usage: node scripts/check-collab-shutdown.mjs --login-url "<link>"');
	process.exit(2);
}
const port = values.port;
const base = `http://localhost:${port}`;
const maxShutdownMs = Number(values['max-shutdown-ms']);
const TYPED = `Typed before SIGTERM ${Date.now()}`;

function startServer() {
	const child = spawn('node', ['--env-file=.env', 'server.js'], {
		env: { ...process.env, PORT: port, HOST: '127.0.0.1', ORIGIN: base },
		stdio: ['ignore', 'ignore', 'inherit'],
	});
	const exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
	return { child, exited };
}

async function waitForHealth() {
	for (let i = 0; i < 120; i++) {
		try {
			if ((await fetch(`${base}/api/health`)).ok) return;
		} catch {
			// Not listening yet.
		}
		await new Promise((r) => setTimeout(r, 250));
	}
	throw new Error('Server did not become healthy');
}

let server = startServer();
const browser = await chromium.launch({ executablePath: process.env.PW_EXE });
let failed = false;
try {
	await waitForHealth();
	const context = await browser.newContext();
	const page = await context.newPage();
	await page.goto(loginUrl);
	await page.waitForURL(/\/home/, { timeout: 30_000 });
	const id = await page.evaluate(async () => {
		const res = await fetch('/api/documents.create', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ title: 'Shutdown check' }),
		});
		return (await res.json()).data.id;
	});
	await page.goto(`${base}/doc/${id}`);
	const editor = page.locator('.ProseMirror[contenteditable="true"]');
	await editor.waitFor({ timeout: 20_000 });
	await editor.click();
	await page.keyboard.type(TYPED);
	await page.waitForTimeout(300);

	const killedAt = Date.now();
	server.child.kill('SIGTERM');
	const timeout = new Promise((resolve) => setTimeout(() => resolve('timeout'), maxShutdownMs));
	const outcome = await Promise.race([server.exited, timeout]);
	const shutdownMs = Date.now() - killedAt;
	if (outcome === 'timeout') {
		server.child.kill('SIGKILL');
		throw new Error(`Shutdown took longer than ${maxShutdownMs} ms`);
	}
	await page.close();

	server = startServer();
	await waitForHealth();
	const data = await (await context.request.get(`${base}/doc/${id}/__data.json`)).text();
	const stored = data.includes(TYPED);
	console.log(JSON.stringify({ documentId: id, shutdownMs, exitCode: outcome, stored }));
	if (!stored) throw new Error('The typed text was not stored before the shutdown');
} catch (err) {
	failed = true;
	console.error(err instanceof Error ? err.message : err);
} finally {
	await browser.close();
	server.child.kill('SIGTERM');
	await server.exited;
}
process.exit(failed ? 1 : 0);
