# Source

Vendored from https://github.com/Leonxlnx/unlazy (MIT, see LICENSE) at commit
16671491f6679ad9378f52604d3bc2415b4120c7 (2026-09-03, version 2.1.0 source).

Kept: SKILL.md, LICENSE, SECURITY.md, references/, templates/, scripts/,
research/ (linked from references). Left out: the upstream README, CHANGELOG,
CONTRIBUTING, tests/, package.json, agents/openai.yaml (Codex) and CI.

Reviewed before adding: the scripts use only Node built-ins, make no network
calls and send no telemetry. `scripts/gate-check.mjs` runs `CHECK:` lines from
a gates file through the shell only after an explicit `--approve`; approvals
are kept in `~/.unlazy/approved`, outside the repo. The optional Stop hook
(`scripts/install-hooks.mjs`) is not installed: it writes
`.claude/settings.local.json` and must only be installed when the owner asks.

To update, copy the same folders from a newer upstream commit, review the diff
of `scripts/`, and change the commit above.
