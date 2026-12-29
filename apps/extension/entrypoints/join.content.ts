/**
 * Runs on the join page. Reads the secret from the URL fragment, hands it to
 * the extension (which asks the person first) and reports progress back to the page.
 *
 * Chrome and Edge do not need this on everythingyouneed.dev: that page talks to
 * the background itself (externally_connectable in wxt.config.ts). A content
 * script there would ask every user for a new permission and switch the
 * extension off until they accept it. Firefox has no externally_connectable.
 */
import { parseLink } from '@lt/core';
import { linkView } from '@/lib/join-view';
import type { HostView } from '@/lib/messages';
import { toBg, toEngine } from '@/lib/rpc';

/** The address before version 0.1.5: older extensions and apps still make these links. */
const OLD_PAGE = 'https://klaasvm.github.io/listen-together/*';

export default defineContentScript({
  matches: {
    chrome: [OLD_PAGE],
    edge: [OLD_PAGE],
    firefox: [OLD_PAGE, 'https://everythingyouneed.dev/*tools/listen-together/join/*'],
  },
  runAt: 'document_end',
  main() {
    const post = (data: Record<string, unknown>) => window.postMessage({ source: 'lt-extension', ...data }, location.origin);
    document.documentElement.dataset.ltExtension = '1';
    post({ type: 'present' });

    let poll: ReturnType<typeof setInterval> | undefined;

    async function report() {
      const v = await toEngine<HostView>({ type: 'getView' });
      if (v) post({ type: 'view', view: linkView(v) });
    }

    async function join() {
      const secret = parseLink(location.hash);
      if (!secret) return post({ type: 'view', view: { phase: 'invalid' } });
      post({ type: 'view', view: { phase: 'connecting' } });
      await toBg({ type: 'join', secret });
      clearInterval(poll);
      poll = setInterval(() => void report(), 1000);
      void report();
    }

    window.addEventListener('hashchange', () => void join());
    void join();
  },
});
