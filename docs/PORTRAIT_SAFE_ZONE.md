# Portrait safe-zone gate (review draft)

The Shorts creator controls in the observed Android screenshots overlap burned-in text below approximately 70% of the picture. The worker previously burned landscape subtitles before converting to vertical.

The portrait worker now composes the clean timeline into the upper area and burns a separate ASS caption layer at native 1080×1920 dimensions. The shared conservative geometry is the intersection of the configured Shorts, TikTok and Reels estimates: x=64–864, y=150–1240. These are internal guardrails, not platform-certified limits. The worker currently emits YouTube Shorts only; other platforms' export wiring is unchanged.

The filter contains the full source picture above y=1090; white caption text with opaque dark backing uses DejaVu Sans 48 px, bottom anchor y=1216, maximum two lines. Untrusted inline markup, invalid/overlapping times, empty tracks, overlong tokens, non-ASCII glyphs and overly dense cues fail closed. Longer safe text is split into two-line groups with proportional timing; the operator must review word-level timing before publication. Existing SRT tracks are not overwritten. The worker rejects unsupported portrait output sizes. This is a generated-layout gate, not semantic OCR of pre-burned user media: only provide clean source visuals, and review videos with the simulated player before release. Existing renders require separate remediation.

This change is render-only: no upload, scheduling, paid API, deployment or change to publishing policy. Do not merge/deploy until CI and operator review pass. The active YouTube hold remains in place.

Local verification: five malformed or unsafe caption fixtures rejected; portrait source/filter/dimension and zero-short paths verified; actual FFmpeg one-second export completed; a 28-wide-W two-line stress caption raster measured x=147–780, y=1128–1205. Full dependency-based Vitest/typecheck were not run locally (no installed project dependencies); CI provides further verification.
