---- MODULE LedgerCacheRace ----
EXTENDS Naturals

CONSTANT MaxVersion

VARIABLES fileVersion, cacheVersion, cacheCount, pc, beforeVersion, readCount

vars == <<fileVersion, cacheVersion, cacheCount, pc, beforeVersion, readCount>>

Init ==
  /\ fileVersion = 1
  /\ cacheVersion = 0
  /\ cacheCount = 0
  /\ pc = "idle"
  /\ beforeVersion = 0
  /\ readCount = 0

WriterAppend ==
  /\ fileVersion < MaxVersion
  /\ fileVersion' = fileVersion + 1
  /\ UNCHANGED <<cacheVersion, cacheCount, pc, beforeVersion, readCount>>

StartRead ==
  /\ pc = "idle"
  /\ beforeVersion' = fileVersion
  /\ pc' = "read"
  /\ UNCHANGED <<fileVersion, cacheVersion, cacheCount, readCount>>

ReadEvents ==
  /\ pc = "read"
  /\ readCount' = fileVersion
  /\ pc' = "finish"
  /\ UNCHANGED <<fileVersion, cacheVersion, cacheCount, beforeVersion>>

FinishRead ==
  /\ pc = "finish"
  /\ pc' = "idle"
  /\ IF beforeVersion = fileVersion
     THEN /\ cacheVersion' = beforeVersion
          /\ cacheCount' = readCount
     ELSE UNCHANGED <<cacheVersion, cacheCount>>
  /\ UNCHANGED <<fileVersion, beforeVersion, readCount>>

Done ==
  /\ pc = "idle"
  /\ fileVersion = MaxVersion
  /\ UNCHANGED vars

Next == WriterAppend \/ StartRead \/ ReadEvents \/ FinishRead \/ Done

Spec == Init /\ [][Next]_vars

CacheCorrect == cacheVersion = 0 \/ cacheVersion = cacheCount
CacheVersionBounded == cacheVersion <= fileVersion


====
