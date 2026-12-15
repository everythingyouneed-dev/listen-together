import { browser, type PublicPath } from 'wxt/browser';

/**
 * Firefox (MV2): runs one of our unlisted scripts in the page's own JavaScript
 * world. The usual way is an inline <script>, but sites with a strict CSP
 * (open.spotify.com) block inline scripts. Their CSP does allow eval, so then
 * the page's own eval runs it instead.
 */
export async function injectPageScript(path: PublicPath): Promise<void> {
  const code = await fetch(browser.runtime.getURL(path)).then((r) => r.text());
  const flag = `data-lt-${path.replace(/[^a-z0-9]/gi, '')}`;
  const root = document.documentElement;
  const marked = `document.documentElement.setAttribute(${JSON.stringify(flag)}, '1');\n${code}`;

  const script = document.createElement('script');
  script.textContent = marked; // runs synchronously when appended, unless the CSP blocks it
  (document.head ?? root).append(script);
  script.remove();
  if (root.hasAttribute(flag)) return;

  const page = (window as unknown as { wrappedJSObject?: { eval(code: string): unknown } }).wrappedJSObject;
  page?.eval(marked);
  if (!root.hasAttribute(flag)) throw new Error(`could not run ${path} in the page`);
}
