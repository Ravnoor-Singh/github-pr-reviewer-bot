/**
 * Shared fakes for integration tests. The suite must pass in CI with no
 * MongoDB and no secrets, so Mongoose model statics are stubbed with
 * in-memory implementations (via vi.spyOn in each test file) that honour
 * the query filters the controllers pass — that is what lets ownership
 * tests fail if a controller ever drops its owner scoping.
 */

/** A thenable query stub supporting the chain shapes controllers use. */
export function fakeQuery<T>(value: T): any {
  const query: any = {
    lean: () => Promise.resolve(value),
    sort: () => query,
    skip: () => query,
    limit: () => query,
    select: () => query,
    then: (resolve: (v: T) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve(value).then(resolve, reject),
  };
  return query;
}

/** True when every key in `filter` strictly equals (string-compared) doc's. */
export function matchesFilter(doc: Record<string, any>, filter: Record<string, any>): boolean {
  return Object.entries(filter).every(([key, expected]) => {
    const actual = doc[key];
    if (expected === null || expected === undefined) return actual == null;
    return String(actual) === String(expected);
  });
}

let idCounter = 0;
/** Deterministic 24-hex ObjectId-shaped string. */
export function fakeObjectId(): string {
  idCounter += 1;
  return idCounter.toString(16).padStart(24, "0");
}
