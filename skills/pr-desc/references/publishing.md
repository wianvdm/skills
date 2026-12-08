# Confirmation and publication

Publication updates an existing PR only. Never create a PR, push a branch, merge, change reviewers or edit linked issues as a side effect. Use the helper commands in `SKILL.md`; paths below stay inside the artifact scope.

## Local-only confirmation

For no PR, an unsupported provider or offline mode, show the resolution header, complete title and body, and every image with its local path and visible state. Record the approved hashes, leave status `drafted`, and stop at phase 6 with the current draft path plus copyable title and body. No upload or remote write is authorized.

## Before online confirmation

1. Read the PR's status, title, body, source, target and attachment metadata as structured data. Require open/active status and the resolved source and target. Save the provider's JSON readback as `readback.json`; on Windows PowerShell 5.1, use its `cmd /c "<cmd> > readback.json"` form.
2. Run `classify readback.json --field <name> [--template native-r<n>.md] [--published <sha256>]`, with field `body` for GitHub or `description` for Azure DevOps; omit unavailable options:
   - **Empty:** say the draft fills an empty description.
   - **Native template:** its normalized text equals the recorded raw native template; say it replaces the untouched template.
   - **Previously published:** its raw hash equals state's published hash; name the publication date.
   - **External edit:** anything else. Show the full current body and obtain a separate explicit yes to replace it.
3. Show every title change as `old → new`.
4. Resolve attachment-name collisions with the provider rules. Never overwrite an existing image that older text or comments may reference.
5. Show the resolution header, complete title and body, and each image with its local path, intended action and visible state. Record the approved body and file hashes plus the current PR title/body hash in state.

No approval means no uploads and no remote writes. Any edit after confirmation voids approval and returns to phase 5 with a new draft revision.

## Publish

1. Run `hash` on the approved draft and files. Any difference returns to confirmation.
2. Re-read the PR. A changed head, title, body, target or status invalidates the confirmation. Stop and show the conflict.
3. Upload or attach images using the provider reference. Do not overwrite a different existing attachment.
4. Set title and body using the provider's supported operation. A provider may rewrite local attachment references to hosted URLs; no other text transformation is allowed.
5. Read back title and body as structured data into `readback.json`, never lossy tabular output. Require the exact approved title and unchanged head.
   - Without attachment rewriting, run `compare draft-r<n>.md readback.json --field body` for GitHub or `--field description` for Azure DevOps.
   - For GitHub attachments, run `expect draft-r<n>.md --map <local=url>... --out expected.md`, then `compare expected.md readback.json --field body`.
   Apart from BOM decoding, exact comparison permits no normalization. Exit 2 is a mismatch and stops completion.
6. Fetch every image and require a successful response of the expected image type. Confirm that no local attachment reference remains.
7. Record the published body hash, attachment actions, PR head and timestamp in state.

A partial provider failure requires a readback and an accurate report before any retry. Do not blindly repeat a write whose remote outcome is unknown. An authentication or API failure after remote work begins is a hard stop, not a silent transition to offline.

## Afterwards

Leave older unlinked attachments in place. A later manual edit becomes an unknown external body on the next run and is never overwritten silently. To change one line, redraft, confirm and replace the complete body rather than editing remote text piecemeal.
