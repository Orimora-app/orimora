import { describe, it, expect } from 'vitest';
import { getUploadsBackupMode, setUploadsBackupMode } from './backup-uploads-mode';
import { useTestTransaction } from '../../../tests/helpers/db';

describe('uploads backup mode', () => {
	const { getDb } = useTestTransaction();

	it('defaults to provider when unset', async () => {
		expect(await getUploadsBackupMode(getDb())).toBe('provider');
	});

	it('persists and reads back the chosen mode', async () => {
		const db = getDb();
		await setUploadsBackupMode(db, 'replicate');
		expect(await getUploadsBackupMode(db)).toBe('replicate');
		await setUploadsBackupMode(db, 'provider');
		expect(await getUploadsBackupMode(db)).toBe('provider');
	});
});
