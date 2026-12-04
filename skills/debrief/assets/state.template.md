<!--
Template: state.md, machine state for delta runs. Rules: references/state.md.
Current tables only. History, assumption history and runs live in history.md (append-only).
Phase 2 writes the stub; *_seen keys are written only in phase 8.
Delete this comment when filling.
-->
---
skill: debrief
version: 3
state_schema: 4
owner: debrief
key: debrief-{Id}
work_item: {Id}
project: {project}
type: {type}
title: {title}
item_state: {state}
preset: {preset name}
preset_hash: {first 12 hex of sha256}
tracker: {ado | manual}
rev_seen: {rev}
changed_date_seen: {ISO date}
comment_ids_seen: [{ids}]
attachment_ids_seen: [{ids}]
secondary_seen: { {source}: "{delta key}" }
repo_head_seen: {short sha}
docs_refs_seen: { {doc}: {ref} }
audience: {developer | stakeholder}
parent: {id | null}
parent_report: {path | null}
goal_status: {confirmed | sourced | unconfirmed}
goal_text: |-
  End goal: {End goal, one sentence}
  D1. {Done condition}
  D2. {Done condition}
goal_confirmed_by: {user | author | plain-language source citation | empty}
goal_confirmed_at: {YYYY-MM-DD | empty}
goal_question: {Q<n> | empty}
readiness: {Red | Amber | Green}
last_phase_complete: {0-8}
report_status: {partial | complete}
updated_at: {ISO datetime}
---

## Sources Seen

| Source | Identity | Size / rev | First seen | Last changed | Read |
|---|---|---|---|---|---|

## Requirements Tracked

| Req | Type | Obligation | Source | Status | Confidence | Flags | Grounded at | Gap |
|---|---|---|---|---|---|---|---|---|

## Proposed Criteria

| PC | Text | Covers | Origin | Status | Drafted at | Disposition |
|---|---|---|---|---|---|---|

## Assumptions Tracked

| Asm | Text | Basis | Spans | Status | Divergence | Test run | Settled by | Challenged at |
|---|---|---|---|---|---|---|---|---|

## Questions Tracked

| Q | Text | Source ids | Moves | Status | Answer | Answered at |
|---|---|---|---|---|---|---|

## Conflicts

{Contradictions between sources, the precedence applied, whether settled. Or: "None."}

## Established Facts

- {What grounding proved, with file:line or query, so later evaluators do not re-derive it.}

## Depth of Understanding

| Area | Read | Reason |
|---|---|---|
