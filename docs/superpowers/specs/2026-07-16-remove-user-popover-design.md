# Remove User Popover Design

## Goal

Remove the account and subscription popover shown after authentication and when
the signed-in username is clicked.

## Scope

- Remove the `UserPopover` UI and its mount point from the authentication shell.
- Keep the signed-in username/avatar as non-interactive display content.
- Preserve authentication, silent authentication, user-info retrieval, and the
  existing logout IPC implementation. The removed popover is the only current
  UI entry point for logout, so logout will no longer be exposed from this area.

## Behavior

After authentication succeeds, the app transitions directly to its normal UI.
Clicking the username or avatar has no effect. No account, plan, email, user ID,
or upgrade-consultation dialog is rendered.

## Validation

Add a source-level regression test confirming that `AuthGuard` does not import
or render `UserPopover`, then run lint, typecheck, and the unit suite.
