// Start consuming an async iterable immediately and buffer its items, so work (TTS) runs
// while earlier audio is still playing. onFirst fires when the first item is produced.
export function eager<T>(src: AsyncIterable<T>, onFirst?: () => void): AsyncIterable<T> {
  const buf: T[] = [];
  let done = false;
  let cancelled = false;
  let error: unknown;
  let wake: (() => void) | undefined;
  let first = true;

  void (async () => {
    try {
      for await (const x of src) {
        if (cancelled) break;
        if (first) {
          first = false;
          onFirst?.();
        }
        buf.push(x);
        wake?.();
      }
    } catch (e) {
      error = e;
    } finally {
      done = true;
      wake?.();
    }
  })();

  return {
    [Symbol.asyncIterator]: () => ({
      async next(): Promise<IteratorResult<T>> {
        while (!buf.length && !done) await new Promise<void>((r) => (wake = r));
        wake = undefined;
        if (buf.length) return { value: buf.shift()!, done: false };
        if (error) throw error;
        return { value: undefined, done: true };
      },
      async return(): Promise<IteratorResult<T>> {
        cancelled = true;
        buf.length = 0;
        return { value: undefined, done: true };
      },
    }),
  };
}
