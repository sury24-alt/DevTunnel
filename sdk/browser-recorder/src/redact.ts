// Removes secrets before anything leaves the browser. The gateway applies the
// same name list to HTTP traffic: gateway/inspect/redact.go.

export const REDACTED = "[redacted]";
// Anywhere in a name: csrfmiddlewaretoken, newPassword.
const PART = /token|passw|secret|credential|api[-_]?key|private[-_]?key|access[-_]?key/i;
// Only as a whole word: "pin" is one, "shipping" is not.
const WORD = /(?:^|[^a-z])(?:pwd|pass(?:code|phrase)?|jwt|otp|pin|cvv|cvc|ssn|[cx]srf|session|sess|sid|auth|authorization|signature|sig|card[-_ ]?(?:number|no))(?:$|[^a-z])/i;
const JWT = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g;
// The value ends where a URL would, or the JSON string around it.
const QUERY = /([?&#;])([\w.~%[\]-]+)=([^&#"'\\\s<>]+)/g;

export function isSensitiveName(name: string): boolean {
  return PART.test(name) || WORD.test(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2"));
}

export function scrub(text: string): string {
  return text
    .replace(JWT, REDACTED)
    .replace(QUERY, (whole, start: string, name: string, value: string) =>
      // OAuth sends long codes back in the address. A coupon or postal code is shorter.
      isSensitiveName(name) || ((name === "code" || name === "state") && value.length >= 16) ? `${start}${name}=${REDACTED}` : whole,
    );
}

/** Path and query of an address on this site; other sites keep their origin. */
export function cleanURL(address: string): string {
  const u = new URL(address, location.href);
  return scrub((u.origin === location.origin ? "" : u.origin) + u.pathname + u.search + u.hash);
}

/** Serializes for upload. PostgreSQL and strict JSON parsers refuse NUL and lone surrogates. */
export function serialize(value: unknown): string {
  return scrub(JSON.stringify(value)).replace(/(?<!\\)((?:\\\\)*)\\u(?:0000|d[89a-f][0-9a-f]{2})/gi, "$1\ufffd");
}

/** Whether a field's content must stay hidden even if the tester allowed typed text to be recorded. */
export function isSensitiveField(el: Element): boolean {
  const type = el.getAttribute("type")?.toLowerCase();
  if (type === "password" || type === "hidden") return true;
  const autocomplete = el.getAttribute("autocomplete") ?? "";
  if (/password|one-time-code|cc-/.test(autocomplete)) return true;
  const label = (el as HTMLInputElement).labels?.[0]?.textContent ?? "";
  return [el.getAttribute("name"), el.id, el.getAttribute("aria-label"), el.getAttribute("placeholder"), label].some(
    (s) => !!s && isSensitiveName(s),
  );
}
