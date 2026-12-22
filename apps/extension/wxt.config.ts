import { defineConfig } from 'wxt';

export default defineConfig({
  modules: ['@wxt-dev/module-svelte'],
  // The Firefox sources zip must let AMO reviewers rebuild the extension, so
  // it holds the whole monorepo (packages/core, lockfile), not just this app.
  zip: {
    sourcesRoot: '../..',
    // The apps (apps/app, desktop, android) stay in as workspaces, so `npm ci`
    // still matches the lockfile, but without their native projects and builds.
    excludeSources: [
      'pages/**', '.github/**', 'docs/**', '**/.output/**', '**/.wxt/**', '**/node_modules/**',
      'apps/android/android/**', 'apps/desktop/release/**', 'apps/desktop/app/**', 'apps/desktop/dist/**',
      'apps/desktop/build/**', 'apps/app/dist/**',
      // Never local secrets (keys, credentials files next to the repo).
      '**/*.jks', '**/*.keystore', '**/keystore.properties', '**/.env*', '!(package|package-lock).json',
    ],
  },
  manifest: ({ browser }) => ({
    name: 'Listen Together',
    description: 'Jam together across Spotify and YouTube Music. Peer-to-peer, no account, no server.',
    permissions: ['storage', 'identity', ...(browser === 'firefox' ? [] : ['offscreen'])],
    host_permissions: [
      'https://music.youtube.com/*',
      'https://open.spotify.com/*',
      'https://api.spotify.com/*',
      'https://accounts.spotify.com/*',
    ],
    // The join page asks the extension to join a jam, see onMessageExternal in background.ts.
    ...(browser === 'firefox' ? {} : { externally_connectable: { matches: ['https://everythingyouneed.dev/*'] } }),
    // Asked for only when the user links the extension with the desktop app on
    // the same computer (lib/app-link.ts). Firefox (MV2) keeps it in optional_permissions.
    ...(browser === 'firefox' ? { optional_permissions: ['http://127.0.0.1/*'] } : { optional_host_permissions: ['http://127.0.0.1/*'] }),
    ...(browser === 'firefox'
      ? {
          web_accessible_resources: [
            { resources: ['ytmusic-bridge.js'], matches: ['https://music.youtube.com/*'] },
            { resources: ['spotify-bridge.js'], matches: ['https://open.spotify.com/*'] },
          ],
        }
      : {}),
    ...(browser === 'firefox'
      ? { browser_specific_settings: { gecko: {
            // Never change this: Firefox would see another add-on, and nobody would get updates.
            id: 'listen-together@klaasvm.github.io',
            strict_min_version: '115.0',
            // Required by AMO for new add-ons: we collect no data.
            data_collection_permissions: { required: ['none'] },
          } } }
      : {}),
  }),
});
