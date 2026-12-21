// Bundles the Electron main process and preloads, and copies the shared app UI (apps/app/dist) next to them.
import { build } from 'esbuild';
import { cpSync, rmSync } from 'node:fs';

const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron', 'usocket', 'x11'], sourcemap: false, logLevel: 'info' };

rmSync('dist', { recursive: true, force: true });
await build({ ...common, entryPoints: ['src/main.ts'], outfile: 'dist/main.cjs' });
await build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs' });
await build({ ...common, entryPoints: ['src/player-preload.ts'], outfile: 'dist/player-preload.cjs' });

rmSync('app', { recursive: true, force: true });
cpSync('../app/dist', 'app', { recursive: true });
