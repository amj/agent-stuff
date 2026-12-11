---
name: git-recon
description: Survey a repository's git history before reading code. Use when getting oriented in an unfamiliar repo, assessing churn and risk areas, finding who knows what, or spotting past bug-fix and revert hotspots.
---

# Git History Recon

Before diving into the code, run these commands to build a mental map of where
the action is. Each command answers one question; together they show which files
change most, who owns them, where bugs live, how active the project is, and what
has been reverted in pain.

Run all of them (they are fast), then read the results as a set before choosing
which code to inspect first.

## 1. Hottest files — "What changes most?"

```bash
git log --format=format: --name-only --since="1 year ago" \
    | sort | uniq -c | sort -nr | head -20
```

Files at the top are high-churn: likely under active development, or poorly
factored. Treat them as both the most important and the least stable code.

## 2. Contributors — "Who does the work?"

```bash
git shortlog -sn --no-merges
```

The de facto owners. When a question arises about an area of code, these are
the people whose commits (and commit messages) to study next.

## 3. Bug-fix hotspots — "Where do bugs cluster?"

```bash
git log -i -E --grep="fix|bug|broken" --name-only --format='' \
    | sort | uniq -c | sort -nr | head -20
```

Files that repeatedly needed fixing are fragile or misunderstood. Be extra
careful changing them, and read their fix history (`git log -- <file>`) before
refactoring.

## 4. Activity timeline — "Is this project alive?"

```bash
git log --format='%ad' --date=format:'%Y-%m' | sort | uniq -c
```

Commit volume per month. Reveals release cadence, busy periods, and whether the
project is active, slowing down, or dormant.

## 5. Pain points — "What got reverted?"

```bash
git log --oneline --since="1 year ago" \
    | grep -iE 'revert|hotfix|emergency|rollback'
```

Reverts and emergency fixes mark changes that caused trouble. If a file you are
about to touch appears here, find out what went wrong last time before repeating
the mistake.

## 6. Area ownership — "Who knows each part of the codebase?"

```bash
git log --format='%an' --name-only | paste - - \
    | awk '{print $2, $1}' | sort | uniq -c | sort -nr | head -30
```

Author-by-file counts. Areas owned by a single person are bus-factor-1 zones:
great for finding the right reviewer, risky if that person disappears.
(Adapt the file patterns to the repo's language if needed.)

## 7. Stale code — "What hasn't been touched in ages?"

```bash
for f in $(git ls-files); do \
    echo "$(git log -1 --format='%ad' --date=short -- "$f") $f"; done | sort | head -20
```

Oldest-last-modified files first. Long-untouched files are either stable bedrock
or abandoned — check whether anything still depends on them before changing or
deleting.

## 8. Declared debt — "Where do TODOs cluster?"

```bash
git grep -icE 'TODO|FIXME|HACK|XXX' -- '*.go' '*.ts' '*.js' '*.py' \
    | sort -t: -k2 -nr | head -15
```

Adapt the file globs to the repo's stack. Files dense with TODO/FIXME markers
tend to be where the next bug-fix commit lands; treat them as known-rough areas.

## 9. Merge-conflict hotspots — "What collides across branches?"

```bash
git log --merges --name-only --format='' | sort | uniq -c | sort -nr | head -10
```

Files repeatedly pulled in through merges are contention points between lines of
work. Expect conflicts there when rebasing or merging long-lived branches.

## 10. Commit size trend — "Are changes getting bigger or smaller?"

```bash
git log --shortstat --format='%ad' --date=format:'%Y-%m' \
    | paste - - | awk '{print $1, $4}' | tail -20
```

Insertions per month over time. A rising trend can mean a feature crunch or
growing changesets (riskier reviews); shrinking means tighter, safer commits.

## 11. Abandoned code — "What was deleted recently?"

```bash
git log --diff-filter=D --summary --since="1 year ago" \
    | grep 'delete mode' | head -15
```

Recently removed files show what the project moved on from. Check this before
reviving or re-implementing something that looks missing.

## 12. Branching model — "How does work flow into this branch?"

```bash
git for-each-ref --sort=-committerdate \
    --format='%(committerdate:short) %(refname:short)' refs/heads refs/remotes | head -15
```

Active branches by recency. Many recently-committed branches means work happens
off-main; a single main branch means direct-to-main workflow.

```bash
echo "merges: $(git log --merges --oneline | wc -l) / total: $(git log --oneline | wc -l)"
```

Merge ratio on the current branch. A healthy fraction means merge-based flow;
near-zero merges means either direct commits or squash/rebase merges (which
erase branch evidence from history — check `gh pr list` if available).

```bash
git log --all --not HEAD --oneline | head -10
```

Commits on other branches not yet in the current one. If this is non-empty and
recent, the real action may be off-branch: rerun #1 and #3 with `--all` added
to see churn and fixes across every branch, not just this one.

## Interpreting the results

- Cross-reference: a file appearing in both #1 (churn) and #3 (bug-fixes) is a
  risk area — mention it when planning changes there.
- A file high in #5's history deserves `git log -p -- <file>` on its revert
  before you modify it.
- Cross-reference #8 (TODO density) with #3 (bug-fixes): debt markers plus a fix
  history is the strongest "handle with care" signal in this survey.
- A file high in #9 (merge conflicts) is worth coordinating around before big
  refactors.
- If #12 shows active unmerged branches, treat the #1/#3/#4 results as main-only
  and rerun them with `--all` before drawing conclusions about where work
  happens.
- Summarize findings briefly for the user: top churn files, main contributors,
  and any red flags found. Skip sections that come back empty rather than
  padding the report.