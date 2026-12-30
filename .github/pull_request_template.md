Thanks for contributing! Please fill in the sections below and confirm the checklist.

## What changed and why

<!-- Describe the problem, the approach and anything reviewers should know. Link related issues. -->

## How it was verified

<!-- Commands run and their results, e.g. `npm test` summary; Worker dry-run; manual checks. -->

- [ ] `npm test` passes locally
- [ ] For relay changes: `cd relay/worker && npx wrangler deploy --dry-run --outdir dist` succeeds
- [ ] Tests were added or updated for behaviour changes

## Checklist

- [ ] No real credentials, tokens, cookies, passcodes, password hashes, transcripts, extracted media or personal paths are included
- [ ] The change is focused; unrelated formatting or refactors are separated
- [ ] Documentation was updated (`README.md`, `README.zh-CN.md`, `relay/README.md`, `CHANGELOG.md`) where user-visible behaviour or setup changed
- [ ] Any third-party code is compatible with the MIT License and attributed in `THIRD_PARTY_NOTICES.md`
- [ ] I agree my contribution is licensed under the repository's MIT License
