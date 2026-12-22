# Proposal: finish a half-made sandbox instead of making another project (22 Dec 2026)

Status: tested locally on branch `onboard-cli-resume-22dec` (on top of the 0.1.5 release commit dba4fad). Not part of 0.1.5. Not published. No live project was used.

## Problem
`odile sandbox` creates a project, then its app. Any failure between the two (network drop, 5xx, a plan limit) leaves a Free project with no app. The next run makes another project and overwrites the saved keys, so the first one is lost. Project creation is limited to 3 requests per 60 seconds per address, so a user who retries three times in a minute gets 429 and cannot start at all. The server has no project cleanup (only idle app keys are revoked).

## Change (lib/odile.mjs, about a dozen lines)
- After `gate_create_project`, the sandbox slot is saved with `pending: 1` (the CLI already saved the project and its admin key there).
- The next `odile sandbox` resumes only when the slot says `pending === 1` and holds project id, admin key and gateway. It sets `pending: 2`, says so in one line, and calls `gate_create_app` for that project.
- When the app exists the marker is removed. A resume is tried once: if it fails too, the next run starts a fresh project.

## Why it widens nothing
- Same tool, same key: `gate_create_app` with the project's own admin key that the CLI saved itself, nothing new requested.
- Only a project this command marked pending is resumed. A slot from an older CLI (no marker), from `odile gate create --sandbox`, or a finished sandbox is never reused (three tests).
- No new network calls and no new tool; keys stay in the 0600 config and are never printed (asserted).

## Tests (4 new, 13/13 total; two failed first)
Resume after a failed app step creates exactly one project and two app calls with only the saved key; unmarked slot not reused; one resume then fresh; finished sandbox not reused.

## Not covered
- A lost reply after the app was created (the app exists, its key was never shown): the resume makes a second app named `demo agent`. Harmless on Free, but not detected. Fixing that needs a server-side idempotency key on `gate_create_app`.
- The two shell quickstarts (`/quickstart.sh`, `/actions-quickstart.sh`) and agents using the MCP tools directly can still strand a project. The server-side fix is a Free-project reaper or an idempotency key on project creation; both are Gate changes and need their own approval.

## Rollback
Revert one commit; the marker is an extra field in the config that older code ignores.
