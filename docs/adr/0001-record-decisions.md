# ADR 0001: Record decisions as short ADRs

**Status:** accepted. **Close call:** no.

## Decision

Every choice that would be expensive to reverse, or that a reader would question, gets one short Architecture Decision Record in this folder. [decisions.md](../decisions.md) summarises them on one page. Code comments refer to ADRs by number.

Each ADR states the decision, the main reason, the strongest alternative and why it lost, the cost we accept, when to revisit it, and whether it was close.

## Main reason

The requirement was one sentence, so much of the work was deciding what to build. Code shows what we chose, but not what we rejected or what we knowingly gave up.

## Strongest alternative

One long design document. It lost because it mixes decisions of different ages, and code cannot point to one part of it as easily.

## Cost we accept

Thirteen small files to keep accurate. When a decision changes, we add a new ADR and mark the old one as replaced, instead of rewriting history.

## Revisit when

ADRs are being written for choices nobody would question. That would mean the bar is too low.
