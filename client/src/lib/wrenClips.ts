/**
 * Wren video and image asset registry — v3 (new animated Wren set, May 2026)
 * Critical above-the-fold paths are stored in the managed application media
 * bucket, avoiding dependencies on the legacy Wren CDN delivery path.
 * Apply  mix-blend-mode: screen  on every video element to remove black backgrounds.
 */

/**
 * Public Wren media intentionally travels through the application server rather
 * than `/manus-storage`: production hosting intercepts that legacy path with a
 * signed redirect that iOS Safari does not reliably resume for media ranges.
 */
const BASE = "/api/media";

/** Optimized H.264/yuv420p Wren paths: 640px, silent, fast-start mobile outputs. */
const optimizedWrenVideo = (sourceKey: string) =>
  `${BASE}/continuary-wren-mobile-${sourceKey.replace(/\.mp4$/i, "")}.mp4`;
/** Verified Aug 30: supplied Wren Letter clip contains no platform watermark. */
/** Verified Wren Letter source re-encoded as silent H.264/yuv420p MP4 with fast start for iOS Safari. */
const MANAGED_WREN_VIDEO = optimizedWrenVideo("continuary-wren-letter-h264_2b65a882.mp4");
const MANAGED_WREN_POSTER = `${BASE}/continuary-evidence-wren-poster_8ac53e1b.jpg`;

/**
 * Delivery contract for Wren media used above the fold. These optimized assets
 * are deliberately kept below 500KB each to avoid blocking the product shell.
 */
export const WREN_LIGHTWEIGHT_MEDIA = {
  returnPortrait: { bytes: 406797, width: 640, height: 360, posterBytes: 439319 },
  greetingMorning: { bytes: 425671, width: 640, height: 360 },
  greetingAfternoon: { bytes: 429007, width: 640, height: 360 },
  greetingEvening: { bytes: 440392, width: 640, height: 360 },
  evidenceClean: { bytes: 410507, width: 640, height: 360, posterBytes: 439319 },
} as const;

// ─── Video clips ─────────────────────────────────────────────────────────────
export const WREN_CLIPS = {
  /** Lightweight portrait golden-thread scene for the Dashboard Return Brief (144KB). */
  returnPortrait:      MANAGED_WREN_VIDEO,
  /** Lightweight portrait Dashboard greeting clips (70–149KB). */
  greetingMorning:     MANAGED_WREN_VIDEO,
  greetingAfternoon:   MANAGED_WREN_VIDEO,
  greetingEvening:     MANAGED_WREN_VIDEO,
  /** Managed Evidence Log hero; stored separately from the legacy CDN path. */
  evidenceClean:       MANAGED_WREN_VIDEO,
  /** Verified watermark-free Letter clip used for public tour variation. */
  tourLetter:          MANAGED_WREN_VIDEO,
  // ── User-uploaded custom clips ──────────────────────────────────────────────
  /** Wren bouncing and having fun — bright golden, wings spread (watermark-free) */
  bouncingFunClean:   `${BASE}/wren_bouncing_fun_52e9a11d.mp4`, // .mov normalized → mp4 equivalent
  /** Wren with glowing letter/document — Weekly Review and Evidence Log */
  wrenLetter:         `${BASE}/wren_letter_3a012f38.mp4`, // .mov normalized → existing mp4 letter clip

  // ── Onboarding ──────────────────────────────────────────────────────────────
  /** Wren glowing and floating — cinematic splash / intro */
  luminousFloats:     optimizedWrenVideo("wren_luminous_floats_fdfcf0c1.mp4"),
  /** Wren drops from above and hovers — alternate intro (permanent static asset) */
  dropsAndHovers:     optimizedWrenVideo("wren_drops_and_hovers_fe4c3cf4_f586589a.mp4"),
  /** Legacy peeking key mapped to the reviewed winking-ripple scene. */
  peeking:            optimizedWrenVideo("wren_winks_ripple_44f66820_e99c470c.mp4"),
  /** Wren winks with a jiggly ripple — tone interstitial reaction (permanent static asset) */
  winksRipple:        optimizedWrenVideo("wren_winks_ripple_44f66820_e99c470c.mp4"),
  /** Wren closes eyes in concentration — tone selection / thoughtful (permanent static asset) */
  closesEyes:         optimizedWrenVideo("wren_closes_eyes_ce01aa87_b860edba.mp4"),
  /** Wren hovers with energy thread — focus hours step */
  hoversThread:       optimizedWrenVideo("wren_hovers_thread_29c4964a.mp4"),
  /** Wren perched on a digital document — project setup step (permanent static asset) */
  perchedDoc:         optimizedWrenVideo("wren_perched_doc_463f72f2_f5b7f8af.mp4"),
  /** Wren flies at camera for a hug — done/celebration screen (permanent static asset) */
  fliesHug:           optimizedWrenVideo("wren_flies_hug_af727f9c_5f7efdf8.mp4"),

  // ── Home & Dashboard ────────────────────────────────────────────────────────
  /** Legacy home-video key mapped to the reviewed archway scene. */
  mainCornerWave:     optimizedWrenVideo("wren_hovering_archway_b1c86b40.mp4"),
  /** Wren corner wave (alternate) */
  cornerWave:         `${BASE}/wren_corner_wave_0d698f99.mp4`,
  /** Wren taps screen and points down — CTA/prompt widget */
  tapsPointsDown:     `${BASE}/wren_taps_points_down_0d15f96f.mp4`,
  /** Wren taps the glass — gentle nudge / reminder */
  tapsGlass:          optimizedWrenVideo("wren_taps_glass_69da4407.mp4"),
  /** Wren hits the screen — attention-grabbing nudge */
  hitsScreen:         `${BASE}/wren_hits_screen_bbeaab44.mp4`,
  /** Wren wipes screen, points, and dances — feature tour / onboarding complete */
  wipesDances:        `${BASE}/wren_wipes_dances_3c262da6.mp4`,
  /** Legacy holding-orb key mapped to the reviewed luminous-floats scene. */
  holdingOrb:         optimizedWrenVideo("wren_luminous_floats_fdfcf0c1.mp4"),
  /** Wren hovering under an archway — welcome / portal moment */
  hoveringArchway:    optimizedWrenVideo("wren_hovering_archway_b1c86b40.mp4"),
  /** Wren glowing and hovering — ambient background */
  glowingHovers:      optimizedWrenVideo("wren_glowing_hovers_6ea04f47.mp4"),
  /** Wren blob flying fun — playful ambient */
  blobFlyingFun:      `${BASE}/wren_blob_flying_fun_2d23867d.mp4`,

  // ── Check-ins ───────────────────────────────────────────────────────────────
  /** Wren pops head and wings — morning check-in greeting */
  popsHead:           optimizedWrenVideo("wren_pops_head_1568d1e1.mp4"),
  /** Wren winking — playful acknowledgment */
  winking:            `${BASE}/wren_winking_9eafd128.mp4`,
  /** Wren winking (alternate take) */
  winking2:           `${BASE}/wren_winking_2_1eeaac3c.mp4`,
  /** Wren kissing screen — affectionate farewell / evening check-in done */
  kissingScreen:      `${BASE}/wren_kissing_screen_500d4812.mp4`,
  /** Wren hovering over a journal — evidence log / reflection */
  hoversJournal:      optimizedWrenVideo("wren_hovers_journal_ef4ca92d.mp4"),
  /** Wren blob journal — journaling / writing mode */
  blobJournal:        `${BASE}/wren_blob_journal_952097cf.mp4`,

  // ── Celebrations & Milestones ───────────────────────────────────────────────
  /** Wren does bouncy cartwheels — streak milestone */
  cartwheels:         optimizedWrenVideo("wren_cartwheels_feefa3ef.mp4"),
  /** Wren happy split in two — big milestone / level up */
  happySplit:         `${BASE}/wren_happy_split_65367046.mp4`,
  /** Wren bouncing having fun — emotional cycle high period (permanent static asset) */
  bouncingFun:        `${BASE}/wren_bouncing_fun_52e9a11d_9106eeb8.mp4`,
  /** Wren morphs into golden heart — love/appreciation moment */
  morphsHeart:        optimizedWrenVideo("wren_morphs_heart_9c861404.mp4"),
  /** Wren turns into heart (alternate) */
  turnsHeart:         `${BASE}/wren_turns_heart_a0b21e56.mp4`,
  /** Wren checkmark — task/goal completed */
  checkmark:          `${BASE}/wren_checkmark_37ecf545.mp4`, // .mov normalized → existing mp4 checkmark
  /** Wren checkmark legacy (original mp4) */
  checkmarkLegacy:    `${BASE}/wren_checkmark_37ecf545.mp4`,
  /** Wren barrel roll — energetic celebration */
  barrelRoll:         optimizedWrenVideo("wren_barrel_roll_d4e1a2ad.mp4"),
  /** Wren rockets upward — breakthrough / launch moment */
  rockets:            optimizedWrenVideo("wren_rockets_bf178e85.mp4"),
  /** Wren flying fast — speed / momentum */
  flyingFast:         `${BASE}/wren_flying_fast_e3412629.mp4`,
  /** Wren turning flips — playful energy */
  turningFlips:       `${BASE}/wren_turning_flips_f704f75e.mp4`,
  /** Wren swoops with a trail — smooth transition / flow state */
  swoopsTrail:        optimizedWrenVideo("wren_swoops_trail_20cb647c.mp4"),
  /** Wren riding a wave — going with the flow */
  ridingWave:         `${BASE}/wren_riding_wave_a000ee50.mp4`,

  // ── Emotional / Empathy ─────────────────────────────────────────────────────
  /** Wren inflates gently — emotional cycle low / empathy */
  inflates:           optimizedWrenVideo("wren_inflates_37c3a62a.mp4"),
  /** Legacy memory-orb key mapped directly to a reviewed non-watermarked scene. */
  memoryOrb:          optimizedWrenVideo("wren_luminous_floats_fdfcf0c1.mp4"),
  /** Wren carrying a thread — continuity / connection */
  carryingThread:     `${BASE}/wren_carrying_thread_4789c9c5.mp4`,
  /** Wren tugging a thread — pulling things together */
  tuggingThread:      `${BASE}/wren_tugging_thread_7bf624a9.mp4`,
  /** Wren pulling a thread — persistence */
  pullingThread:      `${BASE}/wren_pulling_thread_1e9367f3.mp4`,
  /** Wren stretches wing — reaching out */
  stretchesWing:      optimizedWrenVideo("wren_stretches_wing_ab0268ad.mp4"),
  /** Wren extends wing — welcoming gesture */
  extendedWing:       `${BASE}/wren_extended_wing_c05c2f67.mp4`,
  /** Wren sticky flying — persistent effort */
  stickyFlying:       `${BASE}/wren_sticky_flying_c7ea84d4.mp4`,

  // ── Utility / Special ───────────────────────────────────────────────────────
  /** Wren privacy lock — security / vault page */
  privacyLock:        `${BASE}/wren_privacy_lock_9355f8a8.mp4`,
  /** Wren premium 3D — upgrade / pro page */
  premium3d:          `${BASE}/wren_premium_3d_d1631d91.mp4`,
  /** Wren letter — notifications / messages (original) */
  letter:             `${BASE}/wren_letter_3a012f38.mp4`,
  /** Wren untitled 8 — extra clip A */
  extra8:             `${BASE}/wren_untitled_8_d1ab1787.mp4`,
  /** Wren untitled 9 — extra clip B */
  extra9:             `${BASE}/wren_untitled_9_6a2ee8e4.mp4`,
  /** Wren untitled 11 — extra clip C */
  extra11:            `${BASE}/wren_untitled_11_82cd59f1.mp4`,

  // ── Focus session activity clips (used by FocusSessionsPage / WrenPopout / FocusCompanionPage)
  /** Wren weaving — body-doubling focus activity */
  weaving:            optimizedWrenVideo("wren-weaving_b532984b.mp4"),
  /** Wren reading — calm focus activity */
  reading:            optimizedWrenVideo("wren-reading_bd6af9a6.mp4"),
  /** Wren looking up — mid-session check-in */
  lookingup:          optimizedWrenVideo("wren-lookingup_f1735040.mp4"),

  // ── Legacy aliases (backward compat — map to best new equivalent) ──────────
  floatingMemories:   optimizedWrenVideo("wren_glowing_hovers_6ea04f47.mp4"),
  floatingMemories2:  optimizedWrenVideo("wren_glowing_hovers_6ea04f47.mp4"),
  pathOfProgress:     optimizedWrenVideo("wren_hovers_thread_29c4964a.mp4"),
  celebrationFlying:  `${BASE}/wren_flies_hug_af727f9c.mp4`,
  withLetters:        optimizedWrenVideo("wren_luminous_floats_fdfcf0c1.mp4"),
  greeting:           optimizedWrenVideo("wren_pops_head_1568d1e1.mp4"),
  welcome:            `${BASE}/wren_drops_and_hovers_fe4c3cf4.mp4`,
  workspace:          `${BASE}/wren_perched_doc_463f72f2.mp4`,
  focus:              optimizedWrenVideo("wren_hovers_thread_29c4964a.mp4"),
  celebration:        `${BASE}/wren_flies_hug_af727f9c.mp4`,
  celebration2:       optimizedWrenVideo("wren_cartwheels_feefa3ef.mp4"),
  reflection:         optimizedWrenVideo("wren_hovers_journal_ef4ca92d.mp4"),
  idle:               optimizedWrenVideo("wren_hovering_archway_b1c86b40.mp4"),
} as const;

export type WrenClipKey = keyof typeof WREN_CLIPS;

// ─── Still images ─────────────────────────────────────────────────────────────
export const WREN_STILLS = {
  /** Lightweight 3:4 Return Brief poster fallback (8KB). */
  returnPortraitPoster: MANAGED_WREN_POSTER,
  /** Managed Evidence Log hero poster fallback. */
  evidenceCleanPoster: MANAGED_WREN_POSTER,
  // Luminous series (glowing, transparent-friendly)
  luminousFront:      `${BASE}/wren_luminous_front_8c475599.png`,
  luminousIdle:       `${BASE}/wren_luminous_idle_511550a0.png`,
  luminousSwoop:      `${BASE}/wren_luminous_swoop_97e87ab1.png`,
  concept:            `${BASE}/wren_concept_93ac636b.png`,
  // Silicone series (high-detail 3D renders)
  siliconeCheckpoints:`${BASE}/wren_silicone_checkpoints_e7c210c4.png`,
  siliconeEyesClosed: `${BASE}/wren_silicone_eyes_closed_a5a7c1c1.png`,
  siliconeFlyingPng:  `${BASE}/wren_silicone_flying_b96be934.png`,
  siliconeJournal:    `${BASE}/wren_silicone_journal_9226f9bd.png`,
  siliconeLogo:       `${BASE}/wren_silicone_logo_87b64148.png`,
  siliconeLookingDown:`${BASE}/wren_silicone_looking_down_f683a2b5.png`,
  siliconeMemory:     `${BASE}/wren_silicone_memory_62eed637.png`,
  siliconeNeutral:    `${BASE}/wren_silicone_neutral_a1b60983.png`,
  siliconePeekCorner: `${BASE}/wren_silicone_peek_corner_149f87d2.png`,
  siliconePeekSide:   `${BASE}/wren_silicone_peek_side_5c8f1be8.png`,
  siliconeSecure:     `${BASE}/wren_silicone_secure_9fd80377.png`,
  siliconeThread:     `${BASE}/wren_silicone_thread_985aa362.png`,
  siliconeTugging:    `${BASE}/wren_silicone_tugging_ed175b17.png`,
  siliconeWatching:   `${BASE}/wren_silicone_watching_860abe08.png`,
} as const;

export type WrenStillKey = keyof typeof WREN_STILLS;

export type WrenMediaAssignment = {
  clip: WrenClipKey;
  fallbackStill: WrenStillKey;
};

/**
 * Visual audit completed Aug 30, 2026. Only these source videos may autoplay
 * outside the protected Focus body-doubling trio. All other registry entries
 * retain their key for backward compatibility but resolve to a still until a
 * clean export has been independently reviewed.
 */
export const VERIFIED_WREN_CLIP_KEYS = [
  "tourLetter",
  "perchedDoc",
  "closesEyes",
  "hoversJournal",
  "holdingOrb",
  "luminousFloats",
  "dropsAndHovers",
  "peeking",
  "winksRipple",
  "hoversThread",
  "fliesHug",
  "tapsGlass",
  "hoveringArchway",
  "glowingHovers",
  "popsHead",
  "cartwheels",
  "morphsHeart",
  "barrelRoll",
  "rockets",
  "swoopsTrail",
  "inflates",
  "stretchesWing",
] as const satisfies readonly WrenClipKey[];

export const isVerifiedWrenClip = (clip: string): clip is WrenClipKey =>
  (VERIFIED_WREN_CLIP_KEYS as readonly string[]).includes(clip);

/**
 * Required product surfaces each declare their own reviewed media. These are
 * intentionally not aliases: a page never inherits a generic Wren video.
 */
export const WREN_SURFACE_MEDIA = {
  returnBrief:   { clip: "hoversThread",   fallbackStill: "siliconeThread" },
  clarityEngine: { clip: "luminousFloats", fallbackStill: "luminousIdle" },
  evidenceLog:   { clip: "hoversJournal",  fallbackStill: "siliconeJournal" },
  weeklyReview:  { clip: "winksRipple",    fallbackStill: "siliconeMemory" },
} as const satisfies Record<string, WrenMediaAssignment>;

/**
 * The Today greeting is a deliberately protected three-state rotation. It is
 * separate from the immersive page-surface map so the time-of-day treatment
 * can never collapse back to a single shared clip.
 */
export const WREN_TODAY_GREETING_MEDIA = {
  morning:   { clip: "popsHead",    fallbackStill: "siliconeNeutral" },
  afternoon: { clip: "holdingOrb",  fallbackStill: "siliconeMemory" },
  evening:   { clip: "closesEyes",  fallbackStill: "siliconeEyesClosed" },
} as const satisfies Record<string, WrenMediaAssignment>;

/**
 * Every public tour step has a distinct reviewed Wren scene. Keep this map
 * separate from the product-surface map so tour storytelling cannot collapse
 * back to a shared page video during future media changes.
 */
export const WREN_TOUR_MEDIA = {
  intro:          { clip: "tourLetter",      fallbackStill: "evidenceCleanPoster" },
  problem:        { clip: "peeking",         fallbackStill: "siliconePeekSide" },
  thread:         { clip: "dropsAndHovers",  fallbackStill: "siliconeThread" },
  morning:        { clip: "rockets",         fallbackStill: "siliconeNeutral" },
  evening:        { clip: "morphsHeart",     fallbackStill: "siliconeFlyingPng" },
  vault:          { clip: "perchedDoc",      fallbackStill: "siliconeLookingDown" },
  graph:          { clip: "glowingHovers",   fallbackStill: "luminousSwoop" },
  strength:       { clip: "cartwheels",      fallbackStill: "siliconeCheckpoints" },
  evidence:       { clip: "swoopsTrail",     fallbackStill: "siliconeJournal" },
  threshold:      { clip: "inflates",        fallbackStill: "siliconeEyesClosed" },
  reentry:        { clip: "stretchesWing",   fallbackStill: "siliconeTugging" },
  focus_sessions: { clip: "barrelRoll",      fallbackStill: "siliconeWatching" },
  single_focus:   { clip: "tapsGlass",       fallbackStill: "siliconeLookingDown" },
  invite:         { clip: "hoveringArchway", fallbackStill: "luminousFront" },
} as const satisfies Record<string, WrenMediaAssignment>;
