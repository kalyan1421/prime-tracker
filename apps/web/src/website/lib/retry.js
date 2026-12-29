const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * `run()`, tried again after each of `delays` while it keeps failing. A refusal
 * that asking again cannot change (404, 401) is not retried.
 */
export async function withRetry(run, delays = [800, 2500, 6000]) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await run()
    } catch (err) {
      const final = err?.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429
      if (final || attempt >= delays.length) throw err
      await wait(delays[attempt])
    }
  }
}
