/**
 * Client call that creates or replaces the backup encryption key
 * (settings → admin → backups).
 *
 * The endpoint is step-up gated (BK-M-1): whoever replaces the key receives the
 * new private key, and backups encrypted from then on are unreadable for the
 * holder of the old recovery code. The call therefore goes through
 * `fetchWithStepUp`.
 */
import * as m from '#lib/paraglide/messages.js';
import { fetchWithStepUp } from '#lib/client/step-up.ts';

export type BackupKeyResult = { ok: true; privateKey: string } | { ok: false; message: string };

export async function requestBackupKey(rotate: boolean): Promise<BackupKeyResult> {
	try {
		const res = await fetchWithStepUp('/api/admin/backup.setupEncryption', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ rotate }),
		});
		const json = (await res.json().catch(() => ({}))) as {
			ok?: boolean;
			code?: string;
			data?: { privateKey?: string };
		};
		if (res.ok && json.ok && json.data?.privateKey) {
			return { ok: true, privateKey: json.data.privateKey };
		}
		return {
			ok: false,
			message:
				json.code === 'step_up_required'
					? m.backup_enc_reverify_failed()
					: m.backup_enc_setup_error(),
		};
	} catch {
		return { ok: false, message: m.backup_enc_setup_error() };
	}
}
