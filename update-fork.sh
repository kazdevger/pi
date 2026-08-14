#!/usr/bin/env bash
# update-fork.sh — update your fork of pi from upstream without losing your changes.
#
# What it does:
#   1. fetches upstream (official pi) and origin (your fork)
#   2. fast-forwards local main to upstream/main and pushes it to your fork
#   3. rebases the current branch (your changes) onto the new upstream/main
#   4. pushes the rebased branch to your fork (--force-with-lease)
#
# Usage:
#   ./update-fork.sh            # full update
#   ./update-fork.sh --continue # after resolving rebase conflicts, finish and push
#   ./update-fork.sh --abort    # cancel an in-progress rebase
#
# Requirements:
#   - remotes "upstream" (https://github.com/earendil-works/pi-mono.git) and "origin" (your fork)
#   - a clean working tree — commit or stash your changes first
#   - the branch carrying your changes checked out

set -euo pipefail

UPSTREAM="upstream"
FORK="origin"
UPSTREAM_BRANCH="main"
MAIN_BRANCH="main"

die() { echo "error: $*" >&2; exit 1; }

rebase_in_progress() {
    [ -d "$(git rev-parse --git-path rebase-merge 2>/dev/null)" ] ||
    [ -d "$(git rev-parse --git-path rebase-apply 2>/dev/null)" ]
}

MODE="full"
case "${1:-}" in
    --continue) MODE="continue" ;;
    --abort) MODE="abort" ;;
    "") MODE="full" ;;
    *) die "unknown argument '$1' (expected: --continue | --abort)" ;;
esac

# run from the repo root regardless of where the script is invoked
cd "$(dirname "$0")"

if [ "$MODE" = "abort" ]; then
    rebase_in_progress || die "no rebase in progress"
    git rebase --abort
    echo "rebase aborted — nothing was pushed"
    exit 0
fi

if [ "$MODE" = "continue" ]; then
    rebase_in_progress || die "no rebase in progress"
    git rebase --continue
else
    # --- checks ---
    git remote get-url "$UPSTREAM" >/dev/null 2>&1 ||
        die "no remote '$UPSTREAM' — add it with: git remote add upstream https://github.com/earendil-works/pi-mono.git"
    git remote get-url "$FORK" >/dev/null 2>&1 || die "no remote '$FORK'"
    rebase_in_progress &&
        die "a rebase is already in progress — resolve conflicts and run './update-fork.sh --continue', or '--abort' to cancel"
    if ! git diff --quiet HEAD || ! git diff --cached --quiet HEAD; then
        die "working tree has uncommitted changes — commit or stash them first"
    fi
    CURRENT="$(git symbolic-ref --short -q HEAD)" ||
        die "not on a branch (detached HEAD) — check out the branch you want to update"

    # --- fetch ---
    git fetch "$UPSTREAM" --prune
    git fetch "$FORK" --prune
    git rev-parse --verify --quiet "refs/remotes/$UPSTREAM/$UPSTREAM_BRANCH" >/dev/null ||
        die "upstream branch '$UPSTREAM/$UPSTREAM_BRANCH' not found"

    NEW="$(git rev-list --count "HEAD..$UPSTREAM/$UPSTREAM_BRANCH")"
    echo "upstream/$UPSTREAM_BRANCH is at $(git log -1 --format=%h "$UPSTREAM/$UPSTREAM_BRANCH") ($NEW new commit(s) since HEAD)"

    # --- sync main to upstream and push ---
    if [ "$CURRENT" = "$MAIN_BRANCH" ]; then
        git merge --ff-only "$UPSTREAM/$UPSTREAM_BRANCH"
        git push "$FORK" "$MAIN_BRANCH"
        echo "done — $MAIN_BRANCH is up to date with upstream and pushed to your fork"
        exit 0
    fi
    git fetch "$UPSTREAM" "$UPSTREAM_BRANCH:$MAIN_BRANCH" # ff-only update of local main
    git push "$FORK" "$MAIN_BRANCH"
    echo "pushed $MAIN_BRANCH (now equal to upstream/$UPSTREAM_BRANCH)"

    # --- rebase current branch ---
    echo "rebasing $CURRENT onto $UPSTREAM/$UPSTREAM_BRANCH ..."
    if ! git rebase "$UPSTREAM/$UPSTREAM_BRANCH"; then
        echo
        echo "rebase stopped on conflicts. Resolve them, then run:"
        echo "  git add <resolved files>"
        echo "  ./update-fork.sh --continue"
        echo "(or ./update-fork.sh --abort to cancel)"
        exit 1
    fi
fi

# --- push the (rebased) current branch ---
CURRENT="$(git symbolic-ref --short -q HEAD)" || die "not on a branch (detached HEAD)"
if git rev-parse --verify --quiet "refs/remotes/$FORK/$CURRENT" >/dev/null; then
    git push --force-with-lease "$FORK" "$CURRENT"
else
    git push -u "$FORK" "$CURRENT"
fi
echo "done — $CURRENT rebased on upstream/$UPSTREAM_BRANCH and pushed to your fork"
echo "note: if the rebase changed dependencies, run: npm ci --ignore-scripts"
