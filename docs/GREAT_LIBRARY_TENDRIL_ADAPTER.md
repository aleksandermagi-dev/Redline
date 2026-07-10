# Great Library Tendril Adapter

The Continuity Agent has a disabled-by-default client for querying attributed
shared Library knowledge and submitting continuity lessons as proposals.

```text
CONTINUITY_LIBRARY_TENDRIL_ENABLED=true
GLOA_TENDRIL_URL=http://127.0.0.1:47832
GLOA_TENDRIL_TOKEN=<Continuity Agent token issued once by Aleks>
```

The adapter is not registered as an autonomous workflow and has no `act`,
publication, deletion, reclassification, identity/memory mutation, or Private
Vault capability. It can be called only by an explicitly configured local
Continuity workflow while the Library desktop service is running.
