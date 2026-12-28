/**
 * Behavioral test for the YjsHistory Tiptap extension.
 *
 * Verifies that the bridged undo/redo commands:
 *   - Return false (= disabled in toolbar) when no handlers are registered
 *     (e.g. solo mode where collaboration-provider never ran).
 *   - Return false when the Yjs undo manager reports nothing to undo/redo.
 *   - Return true and DON'T mutate state when Tiptap probes via
 *     `editor.can()` (dispatch is undefined).
 *   - Return true and DO call the y-prosemirror helper when Tiptap actually
 *     commits the command (dispatch is provided).
 *   - Mark Tiptap's own transaction as not to be dispatched when they commit,
 *     because the helper has already moved the editor state on.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { YjsHistory } from './yjs-history';
import {
	clearYjsHistoryHandlers,
	registerYjsHistoryHandlers,
	getYjsHistoryHandlers,
} from './yjs-history-registry';

interface MockUndoManager {
	canUndo: ReturnType<typeof vi.fn> | (() => boolean);
	canRedo: ReturnType<typeof vi.fn> | (() => boolean);
}

interface CommandArgs {
	state: unknown;
	dispatch?: unknown;
	tr?: { setMeta: ReturnType<typeof vi.fn> };
}

type CommandFn = (args: CommandArgs) => boolean;

function buildHandlers(undoManager: MockUndoManager | null) {
	const undoFn = vi.fn();
	const redoFn = vi.fn();
	const pluginKey = {
		getState: vi.fn(() => (undoManager ? { undoManager } : null)),
	} as unknown as import('@tiptap/pm/state').PluginKey;
	registerYjsHistoryHandlers({ undo: undoFn, redo: redoFn, pluginKey });
	return { undoFn, redoFn };
}

function getCmd(name: 'undo' | 'redo'): CommandFn {
	const addCommands = YjsHistory.config.addCommands;
	if (!addCommands) throw new Error('addCommands missing');
	const cmds = (addCommands as () => Record<string, () => CommandFn>).call({
		name: 'yjsHistory',
	} as never);
	const factory = cmds[name];
	if (typeof factory !== 'function') throw new Error(`${name} command missing`);
	return factory();
}

function callUndoCommand(args: CommandArgs): boolean {
	return getCmd('undo')({ tr: { setMeta: vi.fn() }, ...args });
}

function callRedoCommand(args: CommandArgs): boolean {
	return getCmd('redo')({ tr: { setMeta: vi.fn() }, ...args });
}

describe('YjsHistory extension', () => {
	afterEach(() => {
		clearYjsHistoryHandlers();
	});

	it('returns false when no collaboration handlers are registered (solo mode)', () => {
		expect(getYjsHistoryHandlers()).toBeNull();
		expect(callUndoCommand({ state: {}, dispatch: vi.fn() })).toBe(false);
		expect(callRedoCommand({ state: {}, dispatch: vi.fn() })).toBe(false);
	});

	it('returns false when the undo manager has nothing to undo', () => {
		const um: MockUndoManager = {
			canUndo: vi.fn(() => false),
			canRedo: vi.fn(() => false),
		};
		const { undoFn, redoFn } = buildHandlers(um);
		expect(callUndoCommand({ state: {}, dispatch: vi.fn() })).toBe(false);
		expect(callRedoCommand({ state: {}, dispatch: vi.fn() })).toBe(false);
		expect(undoFn).not.toHaveBeenCalled();
		expect(redoFn).not.toHaveBeenCalled();
	});

	it('returns true without mutating when Tiptap is probing via can() (dispatch undefined)', () => {
		const um: MockUndoManager = {
			canUndo: vi.fn(() => true),
			canRedo: vi.fn(() => true),
		};
		const { undoFn, redoFn } = buildHandlers(um);
		expect(callUndoCommand({ state: {} })).toBe(true);
		expect(callRedoCommand({ state: {} })).toBe(true);
		expect(undoFn).not.toHaveBeenCalled();
		expect(redoFn).not.toHaveBeenCalled();
	});

	it('invokes the y-prosemirror helper when committed (dispatch provided)', () => {
		const um: MockUndoManager = {
			canUndo: vi.fn(() => true),
			canRedo: vi.fn(() => true),
		};
		const { undoFn, redoFn } = buildHandlers(um);
		const fakeDispatch = vi.fn();
		expect(callUndoCommand({ state: { tag: 's1' }, dispatch: fakeDispatch })).toBe(true);
		expect(undoFn).toHaveBeenCalledTimes(1);
		expect(undoFn).toHaveBeenCalledWith({ tag: 's1' });
		expect(callRedoCommand({ state: { tag: 's2' }, dispatch: fakeDispatch })).toBe(true);
		expect(redoFn).toHaveBeenCalledWith({ tag: 's2' });
	});

	it('should keep Tiptap from dispatching its own transaction after a committed undo or redo', () => {
		buildHandlers({ canUndo: () => true, canRedo: () => true });
		const undoTr = { setMeta: vi.fn() };
		const redoTr = { setMeta: vi.fn() };
		callUndoCommand({ state: {}, dispatch: vi.fn(), tr: undoTr });
		callRedoCommand({ state: {}, dispatch: vi.fn(), tr: redoTr });
		expect(undoTr.setMeta).toHaveBeenCalledWith('preventDispatch', true);
		expect(redoTr.setMeta).toHaveBeenCalledWith('preventDispatch', true);
	});

	it('should leave the transaction alone when Tiptap only probes via can()', () => {
		buildHandlers({ canUndo: () => true, canRedo: () => true });
		const tr = { setMeta: vi.fn() };
		callUndoCommand({ state: {}, tr });
		callRedoCommand({ state: {}, tr });
		expect(tr.setMeta).not.toHaveBeenCalled();
	});

	it('clearYjsHistoryHandlers() removes the registry binding', () => {
		buildHandlers({ canUndo: () => true, canRedo: () => true } as MockUndoManager);
		expect(getYjsHistoryHandlers()).not.toBeNull();
		clearYjsHistoryHandlers();
		expect(getYjsHistoryHandlers()).toBeNull();
	});
});
