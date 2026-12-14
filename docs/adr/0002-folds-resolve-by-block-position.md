# Folds resolve by block position, not by token arithmetic

A fold range is two integer block numbers resolved against the _current_ block table; nothing derives
a boundary from a token count. The delegated prompt, the `survey` table and the `apply` action all
number blocks the same way, so a plan that reads correctly folds the intended span. Edits are looked up
by the two seqs' positions on the current surface, and `sourceEventSeqs` is exactly the nodes between
them, so a second edit over a node the first edit produced works — that node is simply the next link.

## Considered Options

Deriving the fold point from the aim ("fold the shortest suffix that reaches `aim`") was the older
shape: it needs the model to do arithmetic that the table already did, and every hand-computed endpoint
was one renumbering away from folding the wrong span. An id the model could not have seen is refused
rather than guessed.

## Consequences

Block numbers are positions: a commit renumbers the table, so an `apply` that follows a committed fold
without a fresh `survey` is refused and the refusal names the shift each span caused. Reminder lines
are blocks but never endpoints; they are re-injected every step, so folding one saves nothing.
