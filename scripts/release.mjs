#!/usr/bin/env node
// Usage: npm run release -- <patch|minor|major|x.y.z>
// Raises the version of the extension and the apps (they share one version),
// commits, tags vX.Y.Z and pushes. The tag starts
// .github/workflows/release.yml, which builds and publishes.
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const bump = process.argv[2];
if (!bump) {
  console.error('Usage: npm run release -- <patch|minor|major|x.y.z>');
  process.exit(1);
}

const run = (cmd) => execSync(cmd, { stdio: 'inherit' });
const out = (cmd) => execSync(cmd, { encoding: 'utf8' }).trim();

if (out('git status --porcelain')) {
  console.error('Commit or stash your changes first.');
  process.exit(1);
}
const branch = out('git rev-parse --abbrev-ref HEAD');
if (branch !== 'main') {
  console.error(`Release from main, not from ${branch}.`);
  process.exit(1);
}

const workspaces = ['extension', 'app', 'desktop', 'android'];
run(`npm version ${bump} ${workspaces.map((w) => `-w @lt/${w}`).join(' ')} --no-git-tag-version`);
const { version } = JSON.parse(readFileSync('apps/extension/package.json', 'utf8'));
for (const w of workspaces) {
  const v = JSON.parse(readFileSync(`apps/${w}/package.json`, 'utf8')).version;
  if (v !== version) {
    console.error(`apps/${w} is at ${v}, the extension at ${version}: give an explicit version (npm run release -- ${version}).`);
    process.exit(1);
  }
}
const tag = `v${version}`;

run(`git add ${workspaces.map((w) => `apps/${w}/package.json`).join(' ')} package-lock.json`);
run(`git commit -m "Release ${tag}"`);
run(`git tag -a ${tag} -m ${tag}`);
run('git push --follow-tags');
console.log(`\nPushed ${tag}. Follow the release in the Actions tab on GitHub.`);
