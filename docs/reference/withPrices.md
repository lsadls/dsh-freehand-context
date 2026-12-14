# withPrices

`withPrices(items, reminder) → item[]`. A copy of `items` with `pricedToken` written into every
`.tokens`, so rendering and file writes read the same per-message prices. Items whose `.tokens`
already equals the price are returned unchanged; the input array is never mutated.

---

[The reminder line](../learn/the-reminder-line.md) · [Reference](index.md)
