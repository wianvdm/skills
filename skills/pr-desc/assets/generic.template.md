<!--
Generic fallback template. The PR title is set separately. Preserve the sections that carry
content, remove optional sections whole, and delete every HTML comment when filling.
-->
# {Concise, specific title}

{One to three sentences: the problem or motivation, what changes, and the intended outcome.}

<!-- Optional: omit the Related line when no link adds context. -->
Related: {issue or PR links}

## Changes

- **{Logical change}:** {behavior and important implementation decision; commit hashes optional}

## Screenshots
<!-- Optional: use only for visible changes. One caption per image, then the image. -->

{Caption: what the reviewer should inspect.}

![{Alt text}]({AttachmentReference})

## Verification

- **{Check}:** {tracked command or concise steps; observed result and coverage}
<!-- Omit Not verified when no material gap exists. -->
- **Not verified:** {important unchecked scenario or environment, and why}

## Review focus
<!-- Optional: dependencies, related PRs, limitations or follow-ups. -->

- {Sourced item needing reviewer attention}

## Risk and blast radius

- **Risk:** {specific failure mode and impact, or an evidence-backed low-risk assessment}
- **Blast radius:** {affected users, workflows, data and integrations, with supported boundaries}

## Rollout
<!-- Optional: include rollback here when recovery needs a specific action. -->

1. {Deployer or admin action, or rollback step}
