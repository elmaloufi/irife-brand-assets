# OpenCommit CLI for IRIFE

IRIFE uses OpenCommit as an optional **local developer tool** for drafting Git commit messages. It is not part of GitHub Actions and must not run in CI.

## Why CLI instead of a GitHub Action

OpenCommit v4 removed its GitHub Action after a high-severity security issue affecting the old Action and published Action tags. Do not add `di-sukharev/opencommit@v4.0.1` (or another OpenCommit Action tag) to a workflow. Use the maintained CLI instead.

## Install

Requirements: Node.js and npm versions compatible with the current OpenCommit release.

Install the reviewed CLI release globally:

```bash
npm install --global opencommit@4.0.1
```

Run its setup wizard and configure a supported AI provider:

```bash
oco setup
```

The API key is stored in the user's local OpenCommit configuration (normally `~/.opencommit`), not in this repository. Never commit API keys or paste them into tracked files, workflow YAML, or issue/PR comments. Provider usage may incur charges.

## Enable the Git hook for this checkout

From the IRIFE repository root:

```bash
oco hook set
```

This installs a local Git `prepare-commit-msg` hook. It is a per-checkout setting under Git's hooks directory; it is not committed to the repository and each developer must enable it locally.

Normal workflow:

```bash
git add <reviewed-files>
git diff --cached
git commit
```

OpenCommit drafts the commit message during the commit flow. Review and edit the generated message before completing the commit. Do not use `oco --yes` when you need an interactive review.

To remove the hook:

```bash
oco hook unset
```

If Node.js or OpenCommit is moved or reinstalled, run `oco hook set` again so the hook can refresh its recorded executable paths.

## Data handling and safety

- OpenCommit sends the relevant diff to the configured AI provider. Use it only when the provider and its data-handling terms are approved for the code being changed.
- Review `git diff --cached` before committing. The ignore file is an additional safeguard, not a substitute for reviewing staged changes.
- `.opencommitignore` excludes common environment, credential, database, generated, and binary files from AI context.
- Do not stage secrets, production data, customer data, private keys, or database dumps.
- Do not run the tool in an untrusted checkout. Keep the CLI updated and review release security notes before upgrading.
- This integration does not alter GitHub Actions, CI permissions, branch protection, or deployment workflows.

## Verification checklist

After setup, verify locally:

1. `oco --version` reports the installed version.
2. `oco hook set` completes successfully.
3. `git config --get core.hooksPath` and the hooks directory show no unexpected hook-path changes.
4. Make a harmless test change, stage it, inspect `git diff --cached`, and run `git commit`. Confirm the generated message is editable and no commit is made without your confirmation.
5. Run `oco hook unset` if the test reveals unexpected behavior.

This repository change documents the integration and adds exclusion rules only. It does not install software or configure a developer's local Git checkout.
