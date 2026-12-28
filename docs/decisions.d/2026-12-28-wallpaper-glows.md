---
section: Interface shells and skins
---

- [delegated 2026-12-28] The built-in wallpapers draw their wide colour glows as radial gradients with the same falloff, not as a Gaussian blur filter, and a test refuses a blur above a standard deviation of 18. The filter cost about 2 s a frame at 3840 × 2160 without a GPU (17 ms with the wallpaper hidden), which failed the German storage-banner browser test in CI. The gradients render within 6 of 255 colour levels of the filter in eleven of the twelve drawings and within 11 in the dark Tide.
