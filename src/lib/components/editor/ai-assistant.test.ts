import { describe, it, expect } from 'vitest';
import {
	isBusyState,
	canSubmitMessage,
	nextStateAfterResult,
	nextStateAfterAbort,
	nextStateAfterError,
	contextPreviewText,
	MAX_CHARS,
} from './ai-assistant';

describe('ai-assistant — isBusyState', () => {
	it('is true while streaming or finalizing', () => {
		expect(isBusyState('streaming')).toBe(true);
		expect(isBusyState('finalizing')).toBe(true);
	});

	it('is false for terminal / idle states', () => {
		for (const s of ['idle', 'done', 'partial', 'error'] as const) {
			expect(isBusyState(s)).toBe(false);
		}
	});
});

describe('ai-assistant — canSubmitMessage', () => {
	it('allows a non-empty message within the limit while idle', () => {
		expect(canSubmitMessage('idle', 'hello', MAX_CHARS)).toBe(true);
	});

	it('rejects when not idle', () => {
		expect(canSubmitMessage('streaming', 'hello', MAX_CHARS)).toBe(false);
	});

	it('rejects empty / whitespace-only messages', () => {
		expect(canSubmitMessage('idle', '', MAX_CHARS)).toBe(false);
		expect(canSubmitMessage('idle', '   ', MAX_CHARS)).toBe(false);
	});

	it('rejects messages over the char limit', () => {
		expect(canSubmitMessage('idle', 'x'.repeat(MAX_CHARS + 1), MAX_CHARS)).toBe(false);
	});
});

describe('ai-assistant — nextStateAfterResult', () => {
	it('is done when the server finished (not partial)', () => {
		expect(nextStateAfterResult(false, true)).toBe('done');
		expect(nextStateAfterResult(false, false)).toBe('done');
	});

	it('keeps partial content, else falls back to idle', () => {
		expect(nextStateAfterResult(true, true)).toBe('partial');
		expect(nextStateAfterResult(true, false)).toBe('idle');
	});
});

describe('ai-assistant — nextStateAfterAbort', () => {
	it('keeps content as partial, else idle', () => {
		expect(nextStateAfterAbort(true)).toBe('partial');
		expect(nextStateAfterAbort(false)).toBe('idle');
	});
});

describe('ai-assistant — nextStateAfterError', () => {
	it('keeps a partial answer with content insertable', () => {
		expect(nextStateAfterError(true, true)).toBe('partial');
	});

	it('is a hard error without partial content', () => {
		expect(nextStateAfterError(true, false)).toBe('error');
		expect(nextStateAfterError(false, true)).toBe('error');
		expect(nextStateAfterError(false, false)).toBe('error');
	});
});

describe('ai-assistant — contextPreviewText', () => {
	it('returns short text unchanged', () => {
		expect(contextPreviewText('short')).toBe('short');
		expect(contextPreviewText('')).toBe('');
	});

	it('truncates long text with an ellipsis', () => {
		const out = contextPreviewText('a'.repeat(200), 120);
		// 117 chars + ellipsis (matches the original slice(0, max - 3) + '…').
		expect(out.length).toBe(118);
		expect(out.endsWith('…')).toBe(true);
	});
});
