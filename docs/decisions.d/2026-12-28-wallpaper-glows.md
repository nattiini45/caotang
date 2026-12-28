---
section: Interface shells and skins
---

- [delegated 2026-12-28] The built-in wallpapers draw their wide colour glows as radial gradients with the same falloff, not as a Gaussian blur filter, and a test refuses a blur above a standard deviation of 18. The filter cost about 2 s a frame at 3840 × 2160 without a GPU (17 ms with the wallpaper hidden), which failed the German storage-banner browser test in CI. The gradients render within 6 of 255 colour levels of the filter in eleven of the twelve drawings and within 11 in the dark Tide.
- [owner 2026-11-08] The landing page raises its raw assets cap from 31,400 to 34,500 bytes, because the two wallpapers it copies now carry gradient stops. Measured at 34,168 bytes after naming each gradient colour once (from 36,106); the gzip cap stays, and fewer stops were not taken because they change the drawing.
