# resolveContextPath

`resolveContextPath(cwd, fileTemplate, sessionId, sessionScoped) → string`. Resolves the `file`
configuration field to an absolute mirror path: `~` expands to the home directory, a relative path
resolves against `cwd`, and a `{sessionId}` placeholder is replaced when present. With
`sessionScoped` on (the default) and no placeholder, the sanitized session id becomes a directory
beside the file name (`~/.dsh/fhcxt/<sessionId>/context.json`).

---

[The surface and its mirror](../learn/the-surface-and-its-mirror.md) · [Reference](index.md)
