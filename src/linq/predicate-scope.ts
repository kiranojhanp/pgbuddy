import { Errors, QueryError } from "../errors";

const TRACKED_SCOPE = Symbol("pgbuddy.scope");
const TRACKED_CONSUMED = Symbol("pgbuddy.consumed");

type Tracked = {
  [TRACKED_SCOPE]?: PredicateScope;
  [TRACKED_CONSUMED]?: boolean;
};

/**
 * Tracks every predicate and column handle created while a where callback runs.
 * The scope is used to catch objects that were created but never composed into
 * the returned predicate.
 */
export class PredicateScope {
  readonly entries: object[] = [];
}

let activeScope: PredicateScope | undefined;

export function currentScope(): PredicateScope | undefined {
  return activeScope;
}

export function runInScope<T>(scope: PredicateScope, fn: () => T): T {
  const previous = activeScope;
  activeScope = scope;
  try {
    return fn();
  } finally {
    activeScope = previous;
  }
}

export function registerTracked(value: object, scope = activeScope): void {
  if (!scope) return;
  const tracked = value as Tracked;
  tracked[TRACKED_SCOPE] = scope;
  tracked[TRACKED_CONSUMED] = false;
  scope.entries.push(value);
}

export function markTrackedConsumed(value: object): void {
  (value as Tracked)[TRACKED_CONSUMED] = true;
}

export function trackedScope(value: object): PredicateScope | undefined {
  return (value as Tracked)[TRACKED_SCOPE];
}

export function mergeTrackedScopes(values: readonly object[]): PredicateScope | undefined {
  let scope = activeScope;

  for (const value of values) {
    const valueScope = trackedScope(value);
    if (!valueScope) continue;

    if (scope && scope !== valueScope) {
      throw new QueryError(Errors.WHERE.SCOPE_MISMATCH, { code: "INVALID_WHERE" });
    }
    scope = valueScope;
  }

  return scope;
}

export function assertScopeComplete(scope: PredicateScope, result: object): void {
  const resultTracked = result as Tracked;

  if (resultTracked[TRACKED_SCOPE] && resultTracked[TRACKED_SCOPE] !== scope) {
    throw new QueryError(Errors.WHERE.SCOPE_MISMATCH, { code: "INVALID_WHERE" });
  }

  if (resultTracked[TRACKED_CONSUMED]) {
    throw new QueryError(Errors.WHERE.UNUSED_PREDICATE, { code: "INVALID_WHERE" });
  }

  for (const entry of scope.entries) {
    if (entry === result) continue;
    if (!(entry as Tracked)[TRACKED_CONSUMED]) {
      throw new QueryError(Errors.WHERE.UNUSED_PREDICATE, { code: "INVALID_WHERE" });
    }
  }
}
