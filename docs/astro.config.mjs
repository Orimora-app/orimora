import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightOpenAPI, { openAPISidebarGroups } from 'starlight-openapi';
import mermaid from 'astro-mermaid';

// https://astro.build/config
export default defineConfig({
	// Set PUBLIC_SITE_URL in CI / Coolify to the actual docs URL
	site: process.env.PUBLIC_SITE_URL ?? 'https://docs.orimora.com',
	integrations: [
		// Renders ```mermaid fenced blocks (as published from Orimora) into live
		// diagrams. MUST come before starlight so its rehype step claims mermaid
		// blocks before Expressive Code turns them into a static code block.
		// autoTheme follows the light/dark toggle. Lazy-loads mermaid only on
		// pages that actually contain a diagram.
		mermaid({ autoTheme: true }),
		starlight({
			title: 'Orimora Docs',
			description: 'Documentation and API reference for the Orimora knowledge base.',
			logo: {
				light: './src/assets/logo-light.svg',
				dark: './src/assets/logo-dark.svg',
				replacesTitle: false,
			},
			// Starlight links /favicon.svg on its own; these two cover clients
			// that do not take an SVG icon.
			head: [
				{ tag: 'link', attrs: { rel: 'icon', href: '/favicon.ico', sizes: '32x32' } },
				{ tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' } },
			],
			social: [
				{
					icon: 'github',
					label: 'GitHub',
					href: 'https://github.com/orimora-app/orimora',
				},
			],
			editLink: {
				baseUrl: 'https://github.com/orimora-app/orimora/edit/main/docs/',
			},
			lastUpdated: true,
			tableOfContents: {
				minHeadingLevel: 2,
				maxHeadingLevel: 3,
			},
			expressiveCode: {
				themes: ['github-light', 'github-dark'],
				styleOverrides: {
					borderRadius: '0.5rem',
				},
			},
			components: {
				Head: './src/components/Head.astro',
				PageFrame: './src/components/PageFrame.astro',
				Footer: './src/components/Footer.astro',
			},
			plugins: [
				starlightOpenAPI([
					{
						base: 'api',
						label: 'REST API',
						schema: './public/openapi.json',
						collapsed: true,
					},
				]),
			],
			sidebar: [
				{
					label: 'Getting Started',
					translations: { de: 'Erste Schritte' },
					items: [
						{
							label: 'Introduction',
							translations: { de: 'Einführung' },
							slug: 'guides/introduction',
						},
						{
							label: 'Installation',
							translations: { de: 'Installation' },
							slug: 'guides/installation',
						},
						{
							label: 'Deployment',
							translations: { de: 'Deployment' },
							slug: 'guides/deployment',
						},
						{
							label: 'Coolify Setup',
							translations: { de: 'Coolify Setup' },
							slug: 'guides/coolify',
						},
					],
				},
				{
					label: 'Configuration & Ops',
					translations: { de: 'Konfiguration & Betrieb' },
					items: [
						{
							label: 'Updating Orimora',
							translations: { de: 'Orimora aktualisieren' },
							slug: 'guides/updating',
						},
						{
							label: 'Configuration',
							translations: { de: 'Konfiguration' },
							slug: 'guides/configuration',
						},
						{
							label: 'Email & SMTP troubleshooting',
							translations: { de: 'E-Mail- & SMTP-Fehlersuche' },
							slug: 'guides/email-troubleshooting',
						},
						{
							label: 'Backup & Restore',
							translations: { de: 'Backup & Wiederherstellung' },
							slug: 'guides/backups',
						},
						{
							label: 'Disaster Recovery',
							translations: { de: 'Notfallwiederherstellung' },
							slug: 'guides/disaster-recovery',
						},
						{
							label: 'Secrets rotation',
							translations: { de: 'Secrets-Rotation' },
							slug: 'guides/secrets-rotation',
						},
						{
							label: 'Audit export (SIEM)',
							translations: { de: 'Audit-Export (SIEM)' },
							slug: 'guides/audit-export',
						},
						{
							label: 'Observability',
							translations: { de: 'Observability' },
							slug: 'guides/observability',
						},
						{
							label: 'CI/CD & Releases',
							translations: { de: 'CI/CD & Releases' },
							slug: 'guides/ci-cd',
						},
					],
				},
				{
					label: 'Using Orimora',
					translations: { de: 'Orimora nutzen' },
					items: [
						{
							label: 'AI assistant',
							translations: { de: 'KI-Assistent' },
							slug: 'guides/ai',
						},
						{
							label: 'Editor',
							translations: { de: 'Editor' },
							slug: 'guides/editor',
						},
						{
							label: 'Collaboration',
							translations: { de: 'Kollaboration' },
							slug: 'guides/collaboration',
						},
						{
							label: 'Search',
							translations: { de: 'Suche' },
							slug: 'guides/search',
						},
						{
							label: 'Notifications',
							translations: { de: 'Benachrichtigungen' },
							slug: 'guides/notifications',
						},
						{
							label: 'Install as an app (PWA)',
							translations: { de: 'Als App installieren (PWA)' },
							slug: 'guides/pwa',
						},
						{
							label: 'Tags',
							translations: { de: 'Tags' },
							slug: 'guides/tags',
						},
						{
							label: 'Templates',
							translations: { de: 'Vorlagen' },
							slug: 'guides/templates',
						},
						{
							label: 'Maintenance state',
							translations: { de: 'Pflegezustand' },
							slug: 'guides/maintenance',
						},
						{
							label: 'Gamification',
							translations: { de: 'Gamification' },
							slug: 'guides/gamification',
						},
						{
							label: 'Security & passkeys',
							translations: { de: 'Sicherheit & Passkeys' },
							slug: 'guides/security',
						},
						{
							label: 'Single sign-on (SSO)',
							translations: { de: 'Single Sign-On (SSO)' },
							slug: 'guides/sso',
						},
						{
							label: 'Export',
							translations: { de: 'Export' },
							slug: 'guides/export',
						},
						{
							label: 'Karpathy brain template',
							translations: { de: 'Karpathy-Brain-Vorlage' },
							slug: 'guides/karpathy-brain-template',
						},
						{
							label: 'PARA method',
							translations: { de: 'PARA-Methode' },
							slug: 'guides/para-method',
						},
					],
				},
				{
					label: 'Administration',
					translations: { de: 'Administration' },
					items: [
						{
							label: 'Webhooks',
							translations: { de: 'Webhooks' },
							slug: 'guides/webhooks',
						},
						{
							label: 'Git mirror',
							translations: { de: 'Git-Mirror' },
							slug: 'guides/publishing',
						},
						{
							label: 'Send to (webhook / n8n)',
							translations: { de: 'Senden an (Webhook / n8n)' },
							slug: 'guides/send-to',
						},
						{
							label: 'Team members',
							translations: { de: 'Teammitglieder' },
							slug: 'guides/team-members',
						},
						{
							label: 'Permissions & groups',
							translations: { de: 'Berechtigungen & Gruppen' },
							slug: 'guides/permissions',
						},
						{
							label: 'Storage quotas',
							translations: { de: 'Speicherkontingente' },
							slug: 'guides/storage-quotas',
						},
					],
				},
				{
					label: 'Integrations',
					translations: { de: 'Integrationen' },
					items: [
						{
							label: 'REST API overview',
							translations: { de: 'REST-API Überblick' },
							slug: 'guides/api-overview',
						},
						{
							label: 'MCP & AI integrations',
							translations: { de: 'MCP & KI-Integration' },
							slug: 'guides/mcp',
						},
						{
							label: 'n8n',
							translations: { de: 'n8n' },
							slug: 'guides/n8n',
						},
						{
							label: 'Obsidian Plugin',
							translations: { de: 'Obsidian Plugin' },
							slug: 'reference/obsidian',
						},
						{
							label: 'Static sites (Astro, Starlight …)',
							translations: { de: 'Statische Seiten (Astro, Starlight …)' },
							slug: 'guides/static-sites-pull',
						},
						{
							label: 'WordPress',
							translations: { de: 'WordPress' },
							slug: 'guides/wordpress',
						},
						{
							label: 'Kirby',
							translations: { de: 'Kirby' },
							slug: 'guides/kirby',
						},
					],
				},
				{
					label: 'Reference',
					translations: { de: 'Referenz' },
					items: [
						{
							label: 'Architecture',
							translations: { de: 'Architektur' },
							slug: 'reference/architecture',
						},
						{
							label: 'Database Migrations',
							translations: { de: 'Datenbank-Migrationen' },
							slug: 'reference/migrations',
						},
						{
							label: 'Audit log actions',
							translations: { de: 'Audit-Log-Aktionen' },
							slug: 'reference/audit-actions',
						},
					],
				},
				{
					label: 'Legal & Compliance',
					translations: { de: 'Recht & Compliance' },
					items: [
						{
							label: 'DPA template',
							translations: { de: 'AVV-Vorlage' },
							slug: 'legal/dpa-template',
						},
						{
							label: 'Sub-processors',
							translations: { de: 'Subprozessoren' },
							slug: 'legal/subprocessors',
						},
					],
				},
				{
					// Dogfooding: pulled live from Orimora at build time (see
					// scripts/pull-orimora.mjs). The committed index keeps the group
					// present even when nothing is published yet. (Starlight v0.39:
					// autogenerate goes inside `items`, not on the group.)
					label: 'Praxistipps',
					translations: { de: 'Praxistipps' },
					items: [{ autogenerate: { directory: 'praxistipps' } }],
				},
				...openAPISidebarGroups,
			],
			customCss: ['./src/styles/custom.css'],
			// i18n: English is root locale, German under /de/*
			defaultLocale: 'root',
			locales: {
				root: { label: 'English', lang: 'en' },
				de: { label: 'Deutsch', lang: 'de' },
			},
		}),
	],
	// Serve from /docs subpath when hosted alongside the app
	base: process.env.BASE_URL ?? '/',
});

// Orimora-app/orimora — auto-deploy verified 2026-06-17
