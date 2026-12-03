# Formal models

`LedgerCacheRace.tla` is a bounded TLA+ model of the ledger-summary cache versioning protocol. It abstracts ledger contents as a monotonically increasing version and checks that every cached summary version equals the event count cached with it.

Run it with TLC:

```sh
java -cp /path/to/tla2tools.jar tlc2.TLC \
  -config formal/LedgerCacheRace.cfg \
  formal/LedgerCacheRace.tla
```

The checked bound is `MaxVersion = 4`. This is finite-state evidence for the concurrency rule, not a proof about filesystems that permit arbitrary in-place rewrites. Ledger files remain an append-only format.
