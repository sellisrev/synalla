# Hand edits before freezing

- memory_L M11: "cannot be no further than 10 km" -> "must be no further than 10 km" (double negative).
- memory_L M04: removed "Your search is not limited to auctions;" (contradicted the refusal).
- memory_L M04, M06, M08, M09, M11, M13, M19 regenerated after fixing the prompt (zero-cost needs were phrased as "free for them"; M11 was in the past tense; M04 inverted the 5 km limit).
- offers regenerated after reading (prompt now says the distance is where the poster is, and every fact must be stated): M01-n3-R and M03-n1-R (must-have missing), M09-n1-R/C and M13-n1-R/C (buyer posts gave the distance they accept, not where they are), M19-n1-C ("also available on weekday mornings" left Tuesday open), M10-F (a former big-firm employee is independent: truth wrong).
- offers written by hand (the local model failed twice on the planted fact): M01-n3-R (language), M09-n1-R (the restaurant's own location), M19-n1-C (evenings unavailable), M10-F (currently at a big firm). Marked "hand": true in offers.json.
