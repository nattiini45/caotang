---
section: Coherence
---

- The model review's verification reply no longer asks for the two passages or their character offsets ([coherence.md](../architecture/coherence.md) §5.3 Stage 2). A finding quotes the pair's own spans, which extraction has already checked against the text; before, a reply with exact offsets could replace them with a narrower or shifted quote. A reply that does send passages is still read. On the same recorded batches, MiniMax-M3.1-Flash wrote about 2,900 output tokens per batch before and 1,000 after (12 calls each), and MiniMax-M4 about 5,300 and 3,400 (8 calls each). One M4 batch in the app had spent all 16,384 output tokens counting characters and returned nothing. In the recorded Flash replies, none of the 5 contradiction verdicts had passages that passed the check. The same wording change on the extraction request showed no benefit on M4, so extraction still asks for offsets. [delegated 2026-12-23]
