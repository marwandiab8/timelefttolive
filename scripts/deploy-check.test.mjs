import assert from 'node:assert/strict';
import test from 'node:test';
import { PRODUCTION_PROJECT, STAGING_PROJECT, deployProblems } from './deploy-check.mjs';

const HEAD = '71be2c43ba7ac677251e5ca78eb596b1034c516e';
const LIVE = '0f97466aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const goodBuild = { commit: HEAD, dirty: false, mode: 'production', webPushKey: true };
const ready = {
  target: 'hosting',
  project: PRODUCTION_PROJECT,
  head: HEAD,
  changed: [],
  onGitHub: true,
  build: goodBuild,
  live: { commit: LIVE },
  liveContained: true
};

test('a clean, pushed production build that keeps what is live may deploy', () => {
  assert.deepEqual(deployProblems(ready), []);
  assert.deepEqual(deployProblems({ ...ready, live: null, liveContained: undefined }), [], 'no build-info.json live yet');
});

test('uncommitted changes or a commit not on GitHub stop a production deploy', () => {
  const [dirty] = deployProblems({ ...ready, changed: ['src/utils/livedWeeks.js', 'src/new.js'] });
  assert.match(dirty, /Uncommitted changes .*src\/utils\/livedWeeks\.js, src\/new\.js/);
  assert.match(deployProblems({ ...ready, onGitHub: false })[0], /71be2c4 is not on GitHub; push it first/);
  assert.match(deployProblems({ ...ready, onGitHub: null, fetchError: 'Could not resolve host' })[0], /Could not check GitHub \(Could not resolve host\)/);
  assert.match(deployProblems({ ...ready, head: null })[0], /not a git checkout/);
});

test('a stale, dirty, staging or keyless dist stops a production hosting deploy', () => {
  assert.match(deployProblems({ ...ready, build: null })[0], /build-info\.json is missing; run npm run build/);
  assert.match(deployProblems({ ...ready, build: { ...goodBuild, commit: LIVE } })[0], /built from 0f97466, not from 71be2c4/);
  assert.match(deployProblems({ ...ready, build: { ...goodBuild, dirty: true } })[0], /built with uncommitted changes/);
  assert.match(deployProblems({ ...ready, build: { ...goodBuild, mode: 'staging' } })[0], /a staging build/);
  assert.match(deployProblems({ ...ready, build: { ...goodBuild, webPushKey: false } })[0], /without VITE_FIREBASE_VAPID_KEY/);
});

test('a deploy that would remove what is live is stopped', () => {
  assert.match(deployProblems({ ...ready, liveContained: false })[0], /live site is built from 0f97466, which 71be2c4 doesn't contain/);
  assert.match(deployProblems({ ...ready, liveContained: null })[0], /isn't on GitHub, so this deploy may remove it/);
  assert.match(deployProblems({ ...ready, live: undefined, liveError: 'fetch failed' })[0], /Could not read the live site's build-info\.json \(fetch failed\)/);
});

test('functions deploys need the git checks only', () => {
  const functions = { target: 'functions', project: PRODUCTION_PROJECT, head: HEAD, changed: [], onGitHub: true };
  assert.deepEqual(deployProblems(functions), []);
  assert.match(deployProblems({ ...functions, changed: ['functions/index.js'] })[0], /functions\/index\.js/);
});

test('staging needs a staging build; other projects are not checked', () => {
  assert.deepEqual(deployProblems({ target: 'hosting', project: STAGING_PROJECT, build: { ...goodBuild, mode: 'staging', dirty: true } }), []);
  assert.match(deployProblems({ target: 'hosting', project: STAGING_PROJECT, build: goodBuild })[0], /a production build; run npm run build:staging/);
  assert.deepEqual(deployProblems({ target: 'hosting', project: 'demo-timelefttolive' }), []);
});
