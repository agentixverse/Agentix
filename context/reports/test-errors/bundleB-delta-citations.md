# Bundle B r3 → final: one line per changed test (all T, test-only)

- door-stops.workerd.test.ts "moving a stop reads the instrument urgently…" (new): threads/errors.mdx gate table, "A close, a cancel, a stop | Never… with every read they need on the way"; red-first for Bundle A r4/r5.
- errors.test.ts "a close during a wait": composer/overview.12: the entry's stop rests before the drill; sent after it, the venue refused it and there was nothing to cancel.
- garbage-net/logic/worker.js (fixture): composer/overview.12: an honest venue rests a stop below the price (as kinds-net does); 9.4d made the stop rest at the venue.
- paper.test.ts "a deposit arrives once": valuation rule 5: the books open from the first statement, so the deposit is sent after it.
- paper.test.ts "an exit on a position the venue already closed": door rule 16 + 9.4d: the one sell is the entry's resting stop, and the close cancels it.
- paper.test.ts "a lost reply… settles it, with one fill": composer/overview.12 + 9.4d: entry done, its stop resting.
- door.test.ts afterAll (fixture): a SIGKILLed host never ran its composers' stop; its logged composer socket folders are removed, as test-host.ts does (G6 ruling: crash = fixture).
