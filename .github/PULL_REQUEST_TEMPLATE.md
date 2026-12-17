<!--
Thanks for contributing to the Vacation Rental Protocol.
See CONTRIBUTING.md for the proposal process and GOVERNANCE.md for how decisions
are made. Keep implementation-specific details out of the standard unless they
are needed as reference examples.

Adding an implementation? Implementations live in their author's own
repository — a PR here should only add a row to IMPLEMENTATIONS.md
(see "Get listed").
-->

## What

<!-- What does this change do? One or two sentences. -->

## Why

<!-- Why is it needed? Link the issue or ADR it addresses. -->

## Type of change

- [ ] Editorial / non-normative (typo, clarification, docs, examples)
- [ ] Backward-compatible addition (MINOR)
- [ ] Normative or breaking change (MAJOR) — requires an ADR in `docs/adr/` and maintainer consensus (GOVERNANCE.md §4–§5)

## Checklist

- [ ] `npm test` passes locally
- [ ] Any change to normative requirements or signing/verification semantics is recorded in an ADR
- [ ] A change under `spec/`, `schemas/` or `contexts/` has its row at the top of the table in `CHANGELOG.md`
- [ ] No change makes VRP depend on a central issuer, registry, or gatekeeper (ADR 0002)
- [ ] Relative links resolve and new/changed JSON validates against its schema
