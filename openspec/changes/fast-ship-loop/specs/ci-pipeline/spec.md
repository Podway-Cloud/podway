## Purpose

What CI runs for a change, when it runs, and what a green result proves. It keeps PR feedback fast on
two shared self-hosted runners without letting green stop meaning validated.

## ADDED Requirements

### Requirement: CI does not run on draft pull requests
CI SHALL NOT run on a push to a draft pull request. It SHALL run when the pull request is opened as
ready, when it is marked ready for review, and on every later push while it is ready.

#### Scenario: GTM pushes to a draft
- **WHEN** a commit is pushed to a draft pull request
- **THEN** no CI job runs on the self-hosted runners

#### Scenario: The draft becomes ready
- **WHEN** the author marks the pull request ready for review
- **THEN** CI runs on its newest commit

### Requirement: Package tests run for changed packages and their dependents
On a pull request, `build-test` SHALL run the tests of the packages changed against the base branch and
of every package that depends on them. A change to the lockfile, the root `package.json`, a root
`tsconfig`, `pnpm-workspace.yaml` or the CI workflow SHALL run every package's tests.

#### Scenario: A pod-agent-only change
- **WHEN** a pull request changes only files under `packages/pod-agent`
- **THEN** `build-test` runs the tests of pod-agent and of the packages that depend on it, and no others

#### Scenario: A lockfile change
- **WHEN** a pull request changes `pnpm-lock.yaml`
- **THEN** `build-test` runs every package's tests

### Requirement: The browser suite runs the scope a change can affect
On a pull request, the e2e job SHALL pick one scope: none, landing or full. Landing SHALL run only the
landing specs (`blog`, `business-*`, `landing-*`) on one shard, and SHALL apply only when every changed file is a marketing page, a landing
component, blog content or docs content. Any change to a package, the dashboard, auth, the gateway or
the e2e helpers SHALL run the full suite.

#### Scenario: A landing copy change
- **WHEN** a pull request changes only `apps/web/app/business/**`
- **THEN** the e2e job runs only the landing specs, on one shard

#### Scenario: A dashboard change
- **WHEN** a pull request changes a dashboard component
- **THEN** the e2e job runs the full suite

### Requirement: A required check never passes in silence
A required check that has nothing to run for a change SHALL pass with a log line that names why (for
example "no package changed"). A skipped scope SHALL be visible in the check's log.

#### Scenario: Docs-only change
- **WHEN** a pull request changes only `docs/**`
- **THEN** `build-test` and `e2e-gate` pass, and each log names the reason it ran nothing

### Requirement: Main gets the full suite after a subset run
After a merge to `main` whose pull request ran a subset, CI SHALL run every package's tests and the
full browser suite on that `main` commit. A failure there SHALL be recorded where the owner sees it.

#### Scenario: A landing-scope PR merges
- **WHEN** a pull request that ran only the landing specs merges
- **THEN** the full browser suite runs on the merge commit on `main`

### Requirement: Coverage runs nightly, not on pull requests
The coverage measurement SHALL run only in the nightly workflow. A pull request's `build-test` SHALL NOT
run it.

#### Scenario: A pull request runs build-test
- **WHEN** `build-test` runs for a pull request
- **THEN** it does not collect coverage

### Requirement: A hotfix PR runs only the browser tests for its area

A pull request labelled `hotfix` SHALL run the typecheck, the affected packages' unit tests, and only the
e2e spec files mapped to the changed paths plus a core set that always runs (a changed spec file runs
itself), on one shard. Its `e2e-gate` SHALL print which specs ran. The push to main that merges it SHALL run
the full e2e suite, and a failed push or nightly run on main SHALL open, or comment on, one "main is red"
issue.

#### Scenario: A custom-domain hotfix
- **WHEN** a PR labelled `hotfix` changes only `apps/web/components/custom-domain-wizard.tsx`
- **THEN** the e2e job runs only `e2e/custom-domains-ux.spec.ts` and the core set (access, dashboard,
  onboarding), on one shard
- **AND** after it merges, main runs the full e2e suite

#### Scenario: Main turns red
- **WHEN** a push or nightly run on main fails
- **THEN** an open "main is red" issue gets a comment with the run link, or one is opened

### Requirement: The browser suite does not pay for avoidable waits

The e2e suite SHALL run its dev server with Turbopack, SHALL drive time-based checks with Playwright's
fake clock where the page schedules work through timers it controls, and SHALL skip screenshot-only
capture tests (no assertions) on pull requests while still running them on main and nightly.

#### Scenario: The film timing check
- **WHEN** the Commute film timing test runs
- **THEN** it advances a fake clock instead of watching the film in real time, and still fails when a
  caption is shorter than its reading time

