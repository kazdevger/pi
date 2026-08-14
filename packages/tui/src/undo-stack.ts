/**
 * Generic undo stack with clone-on-push semantics.
 *
 * Stores clones of state snapshots. Popped snapshots are returned
 * directly (no re-cloning) since they are already detached.
 */
export class UndoStack<S> {
	private stack: S[] = [];

	/**
	 * Push a clone of the given state onto the stack. Defaults to a deep
	 * clone; callers may supply a cheaper custom cloner (e.g. for payloads
	 * that are immutable and can be shared by reference).
	 */
	push(state: S, clone: (state: S) => S = structuredClone): void {
		this.stack.push(clone(state));
	}

	/** Pop and return the most recent snapshot, or undefined if empty. */
	pop(): S | undefined {
		return this.stack.pop();
	}

	/** Remove all snapshots. */
	clear(): void {
		this.stack.length = 0;
	}

	get length(): number {
		return this.stack.length;
	}
}
