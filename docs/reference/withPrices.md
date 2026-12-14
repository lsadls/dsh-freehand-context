# withPrices

`withPrices(items, state) → item[]`. A copy of `items` with `pricedToken` written into every
`.tokens`, so rendering and file writes read the same per-message prices. Items whose `.tokens`
already equals the price are returned unchanged; the input array is never mutated.

---

[The notice line](../learn/the-meter-line.md) · [Reference](index.md)
