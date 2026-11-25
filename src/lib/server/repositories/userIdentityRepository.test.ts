import { describe, expect, it } from 'vitest';
import { userIdentityRepository } from './userIdentityRepository';
import { seedTestTeam, useTestTransaction } from '../../../tests/helpers/db';

describe('userIdentityRepository', () => {
	const { getDb } = useTestTransaction();

	async function twoUsers(label: string) {
		const a = await seedTestTeam(`${label}-a-${Date.now()}`, getDb());
		const b = await seedTestTeam(`${label}-b-${Date.now()}`, getDb());
		// The transaction spans the whole file, so every test uses its own provider key.
		return {
			alice: a.user,
			bob: b.user,
			issuer: `test:${label}`,
			other: `test:${label}:other`,
		};
	}

	it('should link an identity and find it by subject and by user', async () => {
		const { alice, issuer, other } = await twoUsers('uid-link');

		const linked = await userIdentityRepository.link(getDb(), {
			userId: alice.id,
			issuerKey: issuer,
			subject: 'sub-1',
			emailAtLink: alice.email,
		});

		expect(linked).toBe(true);
		const bySubject = await userIdentityRepository.findBySubject(getDb(), issuer, 'sub-1');
		expect(bySubject?.userId).toBe(alice.id);
		expect(bySubject?.lastLoginAt).toBeInstanceOf(Date);
		expect((await userIdentityRepository.findByUser(getDb(), issuer, alice.id))?.subject).toBe(
			'sub-1'
		);
		expect(await userIdentityRepository.findBySubject(getDb(), other, 'sub-1')).toBeNull();
	});

	it('should not hand an identity that is already linked to a second account', async () => {
		const { alice, bob, issuer } = await twoUsers('uid-taken');
		const identity = { issuerKey: issuer, subject: 'sub-1' };
		await userIdentityRepository.link(getDb(), {
			...identity,
			userId: alice.id,
			emailAtLink: alice.email,
		});

		const second = await userIdentityRepository.link(getDb(), {
			...identity,
			userId: bob.id,
			emailAtLink: bob.email,
		});

		expect(second).toBe(false);
		expect((await userIdentityRepository.findBySubject(getDb(), issuer, 'sub-1'))?.userId).toBe(
			alice.id
		);
	});

	it('should not give an account a second identity at the same provider', async () => {
		const { alice, issuer, other } = await twoUsers('uid-second');
		const base = { userId: alice.id, issuerKey: issuer, emailAtLink: alice.email };
		await userIdentityRepository.link(getDb(), { ...base, subject: 'sub-1' });

		expect(await userIdentityRepository.link(getDb(), { ...base, subject: 'sub-2' })).toBe(
			false
		);
		// Another provider is a separate slot.
		expect(
			await userIdentityRepository.link(getDb(), {
				...base,
				issuerKey: other,
				subject: 'sub-2',
			})
		).toBe(true);
	});

	it('should remove one link, or all links of an account', async () => {
		const { alice, issuer, other } = await twoUsers('uid-remove');
		const base = { userId: alice.id, emailAtLink: alice.email, subject: 'sub-1' };
		await userIdentityRepository.link(getDb(), { ...base, issuerKey: issuer });
		await userIdentityRepository.link(getDb(), { ...base, issuerKey: other });

		expect(await userIdentityRepository.unlink(getDb(), issuer, alice.id)).toBe(true);
		expect(await userIdentityRepository.unlink(getDb(), issuer, alice.id)).toBe(false);
		expect(await userIdentityRepository.deleteAllForUser(getDb(), alice.id)).toBe(1);
	});
});
