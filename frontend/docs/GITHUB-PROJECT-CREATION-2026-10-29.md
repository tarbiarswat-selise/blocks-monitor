# GitHub repositories during project creation

Project creation now verifies the chosen existing repository and branch, or creates a private repository immediately in the connected user's personal GitHub account. New repository names are derived from the project name with `repoSlug`; the wizard shows that name read-only.

The server completes GitHub work before inserting the Project record. Owner, repository name, branch, provider and visibility are persisted through the existing Blocks Data Gateway Project write. Missing selections and provider failures do not create a new Project record.

GitHub initialization creates a README so the repository has a branch. If the account's default differs from the requested starting branch, the server creates the requested branch and sets it as default.

## Recovery and collisions

A server-generated HMAC recovery marker in the repository description ties creation to the authenticated user and project submission. A retry with the same request id may recover that repository; a different operation or unrelated same-name repository produces a conflict. The UI explains that users can select the existing repository or rename the project. The server never deletes repositories automatically if a later Gateway write fails; retry the original submission to finish saving it.

Personal-account creation supports private repositories only. Organization/internal repository creation is not offered by this flow; existing accessible organization repositories can still be selected.

## Verification

- 115 focused GitHub, project creation, guided-start and setup tests pass.
- Production build (including TypeScript check) passes.
- Regression tests cover creation before Gateway persistence, project-name derivation, provider failure, missing selections, name collisions, same-submission recovery, concurrent creation responses and different account default branches.
- No live repository or project was created for this implementation; provider creation and Gateway persistence were exercised with test doubles, not a live end-to-end submission.
