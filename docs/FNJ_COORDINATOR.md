# FNJ private production coordinator

Use this path to stage an animation test and keep an auditable review history. The coordinator registers the project with the same worker guards as [Standard 11](FNJ_STANDARD11.md). A successful command records one operation. Consult the resulting blockers before making a decision.

| Profile | Video | Sound | Decision |
| --- | --- | --- | --- |
| Private proof | Progressive 16:9, exact 60/1 or 30/1 | Optional 48 kHz mix | Select a reviewed private cut only |
| Standard 11 pilot | Progressive 16:9, 1920×1080 minimum, 30/1, 18,000 frames | 48 kHz exact sample accounting | Separate master and drawing checks |

Both paths keep `releaseAllowed` false. Neither invokes an upload, paid API or generative renderer. Display frames can hold the same pose for several ticks. No test here counts those ticks as individually authored drawings.

## Trusted operator

Use Node 20 or later with `/usr/bin/ffmpeg` and `/usr/bin/ffprobe`. Set `FNJ_STATE_ROOT` to a private persistent volume shared by the operator, UI and worker. The filesystem must support atomic hard links. Keep the volume, specs, all media and evidence outside the checkout and outside public uploads. Restrict writes to the trusted operator OS account. Identifiers and evidence record trusted operator attestations. They provide no user authentication. Do not expose these operations through an unauthenticated endpoint.

```sh
export FNJ_STATE_ROOT=/private/studio-state
npm run fnj:coordinate -- init /private/sources.json /private/inputs
npm run fnj:coordinate -- status USER PROJECT
npm run fnj:coordinate -- bind USER PROJECT /private/source-receipt.json
npm run fnj:coordinate -- claim USER PROJECT UNIT OWNER 0
npm run fnj:coordinate -- submit USER PROJECT /private/proof.json /private/inputs
npm run fnj:coordinate -- status USER PROJECT UNIT
```

The source register is write-once. Each unit starts at generation 0. A claim advances it to 1. Supply the exact latest generation as `base` for each change. Only the owner may submit. Only the coordinator may hand off ownership. An atomic, append-only file per generation allows only one writer to commit a given change. On conflict read status, compare revisions and reconcile the work before resubmitting. Never auto-rebase an approval.

## Source register

Supply `standard` 11, `userId`, `projectId`, `coordinator`, the original 11-character `youtubeId` and an `assets` array. Use 1–120 ASCII letters, numbers, hyphens or underscores for IDs. Each entry needs a unique `id`, `role`, `version`, relative `file`, lowercase `sha256` and `status` of `approved`, `candidate` or `rejected`. Hashes must be unique. Each file is copied by digest and checked again when used. Rejected inputs are archived only. A source change requires a new project vault and comparison with the prior lock.

| Role | Rules |
| --- | --- |
| `scale-guide`, `flap-guide`, `jack-guide`, `color-guide`, `angles-guide` | Exactly one approved PNG of each role |
| `sequence-sheet`, `model-sheet` | PNG used in a proof. Set `sequence` when indexed. Candidates block formal selection. Retired staging stays outside approved inputs. |
| `episode-source` | One approved owner download for audio references |
| `voice-candidate`, `voice-reference` | Include `speaker`, original asset ID `source`, `startMs`, exclusive `endMs`, exact `text`. Use candidate status before review. |
| `guide-take` | Provisional 48 kHz recording, candidate only, requires `speaker` |
| `performance` | 48 kHz original take with `speaker`, `text`, `referenceHash`, `route` set to `original-approved-local` and `speed` 1 |
| `sequence-index`, `script`, `directive`, `other` | Reference material only |

### Two distinct voice records

For a receipt used with `bind`, supply `asset` (clip ID), `speaker`, `sha256` (clip), `episodeHash`, `sourceHash` from init, `youtubeId`, `startMs`, `endMs`, `text`, `reviewer` and `provenanceEvidence`. Generate each stereo PCM16 WAV directly from the owner download. In the command below the two sample numbers are the source milliseconds multiplied by 48.

```sh
ffmpeg -i "$OWNER" -map 0:a:0 -af "aresample=48000,atrim=start_sample=$START:end_sample=$END" \
  -ac 2 -ar 48000 -c:a pcm_s16le "$CLIP"
```

`bind` decodes the owner source and the submitted clip separately. It compares every PCM byte and the exact sample count, then records a source pin with `listening-approval-open`. An owner download may contain music, effects or overlapping speakers. Byte equality identifies the interval only. Independently verify the speaker, transcript, isolation and suitability of each line.

After that review, use `voice USER PROJECT RECEIPT.json` with the same identity fields, an independent `reviewer`, `listeningEvidence`, `creator`, `creatorApproved` true and `approvalEvidence`. This creates a separate write-once receipt per clip. The creator and coordinator cannot be the listening reviewer. Never infer authorization from the segment match.

## Proof manifest

Supply `unit`, `owner`, `base`, unique `revision`, `fps`, `media` relative path, `mediaHash`, `kind`, `frames` and `cues`. Use `kind` of `action` for no lines or `dialogue` for one or more lines. The gate checks real stream metadata, frame timestamps and total count, then decodes the media. An absent mix blocks approval of spoken material.

Each output frame needs its consecutive zero-based `frame`, `asset` ID, `pose` and `type`. Use `action` or `reaction` without speech metadata unless a visible cue covers that frame. For visible speech use `dialogue`, the matching `speaker` and integrated `mouth` pose. The single-mouth schema rejects simultaneous visible speakers. Offscreen cues can overlap actions.

Each cue has `id`, `speaker`, `text`, inclusive `start`, exclusive `end`, `visibility` of `visible` or `offscreen`, and `take` containing an audio asset ID or null. An original segment must match the registered line. A missing take, provisional recording or unverified speaker leaves the cut open. Review the actual picture and sound to verify the performance, integrated mouth drawings and timing.

### Auditing continuous original dialogue

For a proof using `voice-reference` or `voice-candidate` clips, supply one `sourceWindow` with `asset` set to the approved episode ID, inclusive `startMs` and exclusive `endMs`. Use the original continuous stereo soundtrack. The window must match picture duration to the nearest millisecond. A missing window leaves `source-window-comparison-open` and blocks selection. A declared window that fails validation stops submission.

For each clip, use one or more uniquely identified cues with the same take ID and full registered text. You may trim pauses or split visible and offscreen portions. Their ranges must stay inside the clip within one display frame, never overlap one another and cover at least half its length in total.

The checker compares the full decoded 48 kHz stereo proof against the same interval extracted from the original at zero lag. It checks both channels independently in blocks of at most 200 ms, including pauses. Each active channel needs normalized correlation of at least 0.95 and absolute energy drift of at most 1.5 dB. For original levels at or below −55 dBFS RMS, the RMS difference must remain at or below that floor. At least one channel window must be active. This allows AAC encoding loss and detects many substitutions or retiming errors. The comparison establishes signal similarity only. Speaker attribution, artistic quality and authorization still require independent review.

The `media.audioComparison` record contains the episode hash, sample count per channel, block count, lowest active-channel correlation, maximum energy drift and per-take coverage. Provisional guide recordings can still be submitted for timing review with no source window. Their use blocks approval.

## Decisions and recovery

Use `npm run fnj:coordinate -- OP USER PROJECT RECORD.json`. All records include `unit` and `base`. Except for handoff, copy `revision`, `manifestHash` and `mediaHash` from that candidate's status. A coordinator action needs `actor` equal to the registered coordinator.

| OP | Required evidence |
| --- | --- |
| `handoff` | Coordinator, next `owner` and `reason` |
| `reject` | Coordinator, `start`, `end` and `reason`. Rejection deselects that revision and prevents resubmitting the same media under a new label. |
| `review` | Independent `reviewer` and contiguous `ranges` from zero through the last exclusive frame. Each range includes `start`, `end` and `checks`. |
| `approve` | Coordinator, `reviewHash`, `creator`, `creatorApproved` true and exact-cut `evidence`. Selects only the private revision. |
| `rollback` | Coordinator, `reason` and target revision previously approved for private review. Revalidates the original bytes and leaves the history intact. |

Each reviewed range requires `likeness`, `motion`, `continuity` and `playback`. Include `audibleVoice` for any spoken interval and `integratedMouth` plus `lipSync` for visible speech. Each check must have `status` set to `pass` and observable `evidence`. Use rejection and a fresh revision for corrections. `status USER PROJECT UNIT` returns `currentBlockers` after rechecking the stored evidence and media.

Run `npm run test:fnj` to exercise both the coordinator and master gate with synthetic media. The tests cover concurrent claims, an 88-frame action segment, real 60 fps decoding, exact and incorrect audio, review denial and private rollback.

## Whole-cell comparison

For short full-frame sequences, set each manifest frame’s numeric `key` to the one-based drawing number in row-major order. Run `npm run fnj:coordinate -- panels USER PROJECT CHECK.json` against a stored proof. Include its `unit`, `revision`, `manifestHash` and `mediaHash`. Add a `layouts` object keyed by source ID. Each value gives the number of rows and columns as `grid` and the horizontal trim from each edge in pixels as `inset`. For example, use `{"grid":4,"inset":3}` for a 4×4 sheet with three pixels trimmed on each side. The centered viewport maintains 16:9 framing.

The check compares every decoded frame against every panel of its assigned sheet at 96×54. It flags a closer mirrored match, another drawing that is closer by more than one mean RGB level, or an absolute mean difference above 18 levels. A flash or spray can raise the difference. Inspect each flagged frame at full resolution. This diagnostic cannot prove facial continuity or detect a change too small to survive downsampling. It writes no approval. The comparison is bounded to 3,600 frames and 24 megapixels per 16:9 sheet.
