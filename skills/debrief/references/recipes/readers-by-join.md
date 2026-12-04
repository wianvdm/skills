# Readers by join

**Answers:** if this row changes state (inactive, NULL, filtered out), which consumers lose it, which keep it, and which fold it into a bucket?

## Method

1. **List every reader.** Search both the repo and the deployed database:
   - `git grep -l <object>` over the source directories the preset's Object map names (the whole tree without one)
   - the deployed catalogue of definitions, e.g. on SQL Server `sys.sql_modules` with `CHARINDEX('<object>', definition) > 0`

   Take the union. Readers that exist only in the deployed database are common, so the repo alone undercounts.
2. **Read each deployed definition** and classify how it uses the object:

   | Class | Effect on a row that changes state |
   |---|---|
   | INNER join, or the driving FROM | Row and its quantities disappear |
   | LEFT join | Row kept, the object's columns NULL |
   | EXISTS / IN filter | Row disappears from that filter's result |
   | GROUP BY on the changed column | Row folds into one NULL or "unknown" bucket |
   | Not used despite the name match | No effect; say so |

   In C#, a LINQ `join` without `into … DefaultIfEmpty()` is inner.
3. **Tabulate** object | class | what the object supplies | effect. One row per reader.
4. **Name the user-visible surfaces** behind the readers that drop or fold rows: report, tile, dropdown, export.

## Output

The table goes to `evidence/readers-<object>.md`. The assumption or requirement row gets a one-line result, e.g. "17 of 21 readers drop inactive rows, including the on-hand report".

## Pitfall

A filter can live one level down: a local view with no WHERE clause over a vendor view that filters. Follow the chain until you reach a base table.
