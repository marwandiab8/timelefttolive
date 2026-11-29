#!/usr/bin/env node
// Refuses a production deploy that doesn't match GitHub. Runs as the hosting and functions predeploy (firebase.json):
//   node scripts/deploy-check.mjs hosting|functions
// Firebase passes the project as GCLOUD_PROJECT. Written after 2026-11-28/29: hosting went live from the Surface
// without being pushed, so the next deploy from another machine would have removed it, and this machine's .env had
// no web-push key, so its builds would have broken the digest notifications.
//
// For production (timelefttolive) it needs:
//   - nothing uncommitted (or untracked) in what the target is built from;
//   - HEAD on GitHub (in a branch on origin, after a fetch);
//   - hosting: dist/build-info.json, written by `npm run build` (vite.config.js), from this same commit, built clean,
//     in production mode, with the web-push key; and the live site's commit (its /build-info.json) contained in HEAD,
//     so a deploy never drops work that is live. Roll back with a revert commit or the Hosting console instead.
// Staging (timelefttolive-stg-go) only needs a staging build; other projects aren't checked.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PRODUCTION_PROJECT = 'timelefttolive';
export const STAGING_PROJECT = 'timelefttolive-stg-go';
export const BUILD_INFO_FILE = 'build-info.json';
// What each target is built from: a change here that isn't committed would go live without being on GitHub.
export const TARGET_INPUTS = {
  hosting: ['src', 'public', 'index.html', 'vite.config.js', 'package.json', 'package-lock.json', 'scripts/activityTotalsVersion.mjs', 'scripts/deploy-check.mjs', 'firebase.json'],
  functions: ['functions', 'src/utils', 'scripts/copy-functions-shared.mjs', 'firebase.json']
};

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

function git(args, options = {}) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000, ...options }).trimEnd();
}

function tryGit(args) {
  try {
    return { ok: true, out: git(args) };
  } catch (error) {
    return { ok: false, status: error.status, message: String(error.stderr || error.message).trim().split('\n')[0] };
  }
}

/** Uncommitted or untracked paths among `inputs`, as `git status --porcelain` lists them. */
export function changedPaths(inputs) {
  const status = tryGit(['status', '--porcelain=v1', '--untracked-files=all', '--', ...inputs]);
  if (!status.ok) return null;
  return status.out ? status.out.split('\n').map((line) => line.slice(3)) : [];
}

/** What `npm run build` writes to dist/build-info.json (and so serves at /build-info.json). */
export function buildInfo({ mode, webPushKey }) {
  const head = tryGit(['rev-parse', 'HEAD']);
  const changed = changedPaths(TARGET_INPUTS.hosting);
  return {
    commit: head.ok ? head.out : null,
    dirty: changed === null ? true : changed.length > 0,
    mode,
    webPushKey: Boolean(webPushKey),
    builtAt: new Date().toISOString()
  };
}

/** Vite plugin: emits build-info.json into dist on every build. */
export function buildInfoPlugin({ mode, webPushKey }) {
  return {
    name: 'timelefttolive-build-info',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: BUILD_INFO_FILE, source: `${JSON.stringify(buildInfo({ mode, webPushKey }), null, 2)}\n` });
    }
  };
}

const short = (sha) => (sha ? String(sha).slice(0, 7) : 'unknown');

/**
 * What stops this deploy, as sentences saying what to do; empty when it may go ahead.
 * state: { target, project, head, changed: [paths] | null, onGitHub: true | false | null, fetchError,
 *          build: build-info | null, live: { commit } | null (none live), liveError, liveContained: true | false | null }
 */
export function deployProblems(state) {
  const { target, project } = state;
  const problems = [];
  if (project === STAGING_PROJECT) {
    if (target === 'hosting' && state.build?.mode !== 'staging') {
      problems.push(`dist is ${state.build ? `a ${state.build.mode} build` : 'missing its build-info.json'}; run npm run build:staging before deploying to staging.`);
    }
    return problems;
  }
  if (project !== PRODUCTION_PROJECT) return problems;

  if (!state.head) return ['This is not a git checkout of the project; deploy production from the repository.'];
  if (state.changed === null) problems.push('Could not read git status.');
  else if (state.changed.length) {
    const list = state.changed.slice(0, 8).join(', ') + (state.changed.length > 8 ? `, and ${state.changed.length - 8} more` : '');
    problems.push(`Uncommitted changes would go live without being on GitHub (${list}); commit and push them first.`);
  }
  if (state.onGitHub === null) problems.push(`Could not check GitHub (${state.fetchError || 'git fetch failed'}); a production deploy needs to confirm the commit is pushed.`);
  else if (!state.onGitHub) problems.push(`Commit ${short(state.head)} is not on GitHub; push it first (git push -u origin HEAD).`);

  if (target !== 'hosting') return problems;
  const build = state.build;
  if (!build) {
    problems.push('dist/build-info.json is missing; run npm run build first.');
  } else {
    if (build.commit !== state.head) problems.push(`dist was built from ${short(build.commit)}, not from ${short(state.head)}; run npm run build again.`);
    else if (build.dirty) problems.push('dist was built with uncommitted changes; commit them, then npm run build again.');
    if (build.mode !== 'production') problems.push(`dist is a ${build.mode} build; run npm run build.`);
    if (!build.webPushKey) problems.push('dist was built without VITE_FIREBASE_VAPID_KEY, which would turn off the digest notifications; add it to .env (see .env.example and docs/weekly-digest.md), then npm run build again.');
  }
  if (state.liveError) {
    problems.push(`Could not read the live site's ${BUILD_INFO_FILE} (${state.liveError}), so it can't confirm this deploy keeps what is live.`);
  } else if (state.live?.commit && state.liveContained === false) {
    problems.push(`The live site is built from ${short(state.live.commit)}, which ${short(state.head)} doesn't contain, so this deploy would remove it. Merge that commit in (or push it, if it's on another machine) and build again.`);
  } else if (state.live?.commit && state.liveContained === null) {
    problems.push(`The live site is built from ${short(state.live.commit)}, which isn't on GitHub, so this deploy may remove it. Push it from the machine it was built on, merge it in, and build again.`);
  }
  return problems;
}

/** The live site's build-info.json: { live }, { live: null } before the first deploy that has one, or { liveError }. */
async function liveBuildInfo(project) {
  try {
    const response = await fetch(`https://${project}.web.app/${BUILD_INFO_FILE}`, { cache: 'no-store' });
    // Without the file, Hosting's catch-all rewrite answers with index.html.
    if (response.status === 404 || !String(response.headers.get('content-type') || '').includes('json')) return { live: null };
    if (!response.ok) return { liveError: `HTTP ${response.status}` };
    return { live: await response.json() };
  } catch (error) {
    return { liveError: error.message };
  }
}

async function main() {
  const target = process.argv[2];
  if (!TARGET_INPUTS[target]) throw new Error('Usage: node scripts/deploy-check.mjs hosting|functions');
  const project = process.env.GCLOUD_PROJECT || '';
  const state = { target, project };

  if (project === PRODUCTION_PROJECT) {
    const head = tryGit(['rev-parse', 'HEAD']);
    state.head = head.ok ? head.out : null;
    state.changed = changedPaths(TARGET_INPUTS[target]);
    const fetched = tryGit(['fetch', '--quiet', 'origin']);
    if (!fetched.ok) {
      state.onGitHub = null;
      state.fetchError = fetched.message;
    } else {
      const branches = tryGit(['branch', '-r', '--contains', 'HEAD']);
      state.onGitHub = branches.ok && branches.out.length > 0;
    }
  }
  if (target === 'hosting' && (project === PRODUCTION_PROJECT || project === STAGING_PROJECT)) {
    const file = join(root, 'dist', BUILD_INFO_FILE);
    state.build = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  }
  if (target === 'hosting' && project === PRODUCTION_PROJECT && state.head) {
    Object.assign(state, await liveBuildInfo(project));
    if (state.live?.commit) {
      const contained = tryGit(['merge-base', '--is-ancestor', state.live.commit, 'HEAD']);
      state.liveContained = contained.ok ? true : contained.status === 1 ? false : null;
    }
  }

  const problems = deployProblems(state);
  const where = `${target} to ${project || 'an unknown project'}`;
  if (problems.length) {
    console.error(`\nDeploy check: not deploying ${where}.\n${problems.map((problem) => `  - ${problem}`).join('\n')}\n`);
    process.exit(1);
  }
  const live = state.live?.commit ? `, live ${short(state.live.commit)} included` : state.live === null ? ', no build-info.json live yet' : '';
  console.log(`Deploy check: ${where} ok${state.head ? ` (${short(state.head)} on GitHub${live})` : ''}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Deploy check failed: ${error.message}`);
    process.exit(1);
  });
}
