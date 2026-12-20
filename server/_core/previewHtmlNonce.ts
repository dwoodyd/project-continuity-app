/** Stamp only trusted development-template tags; production HTML is untouched. */
export function nonceViteHtml(html: string, nonce: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(nonce))
    throw new Error("Invalid preview CSP nonce");
  return (
    html
      // Consume the whole element so strings such as "<style>" inside a script
      // are left verbatim. Replacing every tag-shaped substring corrupts JS.
      .replace(
        /<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi,
        (element, tag, attributes, body) =>
          /\bnonce\s*=/i.test(attributes)
            ? element
            : `<${tag} nonce="${nonce}"${attributes}>${body}</${tag}>`
      )
      .replace(/<head>/i, `<head><meta property="csp-nonce" nonce="${nonce}">`)
  );
}
