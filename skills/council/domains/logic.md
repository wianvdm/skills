# Logic domain

Use for algorithms, business rules, state transitions, implementation behaviour, data transformations, and API logic. Assume no framework or test runner.

## Lenses

- **Correctness and boundaries:** Trace primary scenarios from input to outcome. Check preconditions, postconditions, boundaries, invalid input, empty data, and calculations with concrete examples.
- **State and failure:** Check invariants, transitions, side effects, and failures. Inspect concurrency, retries, transactions, and idempotency when relevant. Separate proven faults from unverified risks.
- **Contract and verification:** Check consumer behaviour, compatibility, error contracts, responsibilities, criterion coverage, and unrelated changes.

## Starting criteria

Tailor during Frame; drop irrelevant items.

- Primary scenarios produce required outcomes for representative inputs.
- Boundary and invalid inputs have explicit, correct behaviour.
- Errors and partial failures preserve invariants and side-effect contracts.
- State transitions and consumer contracts preserve settled decisions.
- Existing checks cover changed behaviour and relevant regressions.

## Evidence

Name the file, function, contract clause, or transition. Give a concrete input or sequence, expected result, and observed or logically derived result.

Report exactly which existing checks ran. Test existence proves neither execution nor passing. Mark results `unknown` when inspection cannot establish them.

Identify consumer-visible consequences of proposed corrections. Exclude style preferences unless the brief includes them as criteria.
