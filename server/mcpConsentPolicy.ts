const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Chromium checks native form redirects against the originating document's CSP. */
export function mcpConsentPolicy(currentPolicy: string, redirectUri: string, isolatedLoopbackHttp = false): string {
  const callback = new URL(redirectUri);
  const isLoopback = loopbackHosts.has(callback.hostname);
  if (callback.username || callback.password || callback.hash
    || (callback.protocol !== "https:" && !(callback.protocol === "http:" && isLoopback))
    || (!isLoopback && !/^[a-z0-9.-]+$/i.test(callback.hostname))) {
    throw new Error("Invalid MCP consent callback origin");
  }
  const directives = currentPolicy.split(";").map(value => value.trim()).filter(Boolean)
    .filter(value => !/^form-action(?:\s|$)/i.test(value))
    .filter(value => !(isolatedLoopbackHttp && /^upgrade-insecure-requests$/i.test(value)));
  // This response only: no wildcard, generic https: source, or unregistered host.
  directives.push(`form-action 'self' ${callback.origin}`);
  return directives.join("; ");
}
