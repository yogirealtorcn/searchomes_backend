/**
 * Blocks outbound HTTP during offline dataset checks.
 */
import http from "node:http";
import https from "node:https";

export function installHttpTripwire() {
  const restore = [];
  const fail = (name) => () => {
    const error = new Error(`HTTP request forbidden during offline check (${name})`);
    error.code = "HTTP_FORBIDDEN";
    throw error;
  };
  for (const [target, method] of [
    [http, "request"],
    [http, "get"],
    [https, "request"],
    [https, "get"],
  ]) {
    const original = target[method];
    target[method] = fail(`${method}`);
    restore.push(() => {
      target[method] = original;
    });
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fail("fetch");
  restore.push(() => {
    globalThis.fetch = originalFetch;
  });
  return () => {
    for (const undo of restore) undo();
  };
}

export default installHttpTripwire;
