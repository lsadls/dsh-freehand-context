# Delegated curation

With `curateDelegation` on, a firing meter asks an auxiliary model for fold ranges instead of
instructing the main one. The plugin validates the plan through the same `adopt()` path a file edit
takes and reports `fhcxt status:`; a bad plan is refused as a whole. It costs one extra request per
firing and needs a provider and model that can answer, so it is off by default.

---

[All concepts](index.md) · [Reference](../reference/index.md)
