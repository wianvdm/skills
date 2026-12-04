# Attachments

Attachments often carry the substance. A description that says "technical spec attached" and defers everything to a 22 KB markdown file makes a report that skips the attachment a report about the wrong document.

## Download

Use the tracker's recipe (`references/trackers/<tracker>.md`) into `<report dir>/attachments/`.

- Skip anything over `attachment_max_bytes` and flag it rather than downloading.
- Names are not unique on a ticket. When two share a name, suffix with the first eight characters of the id and say so in the report.
- Check the byte count after each download. A tiny file holding a CLI error message is not the attachment; treat it as unread and inconclusive.

## Reading, by format

| Extension | Reader | Notes |
|---|---|---|
| `.md`, `.txt`, `.sql`, `.cs`, `.js`, `.json`, `.csv`, `.log` | read directly | check the encoding; tracker attachments are usually UTF-8, files from Windows tools may be cp1252 |
| `.png`, `.jpg`, `.gif` | image read | screenshots of screens and error dialogs; describe what is shown, and quote any visible error text verbatim |
| `.docx` | a docx skill, if available | |
| `.xlsx`, `.xlsm`, `.csv` as a workbook | an xlsx skill, if available | sample data and column shapes often matter more than the rows |
| `.pptx` | a pptx skill, if available | |
| `.pdf` | a pdf skill, if available | scanned pages need the OCR path |
| `.zip`, `.7z` | expand into `attachments/<name>.d/` | then apply this table per member |
| anything else | flag as unread | name it in `context.md` Data sources and say what it would take to read |

A skill-based reader that is unavailable falls back to the "flag as unread" row. When that attachment carries the substance, it is a hard stop: offer `manual` (the user pastes its text) first.

## Precedence

An attachment is a source like any other, ranked below the discussion and above the description when they disagree. A spec attachment that contradicts the description usually means the description was written first, but say which you followed and why rather than assuming.

**A spec attachment is not pre-approved.** Its claims about the codebase get grounded exactly like the description's: if it says a procedure ignores a parameter, check the procedure. Specs written ahead of the work go stale the same way descriptions do.

## Revisions

Trackers seldom version attachments. A replaced spec arrives as a new attachment with a new id, often the same filename, and the old one may or may not be removed. `state.md` records id and byte count per attachment; a changed id under a known name is a **new revision**, and every requirement sourced from that file goes stale and is re-evaluated. Keep the old copy in `attachments/`, download the new one beside it with the id suffix (the tracker's download never overwrites a file holding another id), diff them, and report what moved.
