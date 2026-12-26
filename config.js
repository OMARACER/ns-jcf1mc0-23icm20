// OMA NIGHT SHIFT settings for phase 2 (GitHub Pages). Inside the Claude artifact these are not used.
//
// METERED_KEY: the Metered Realtime publishable key (starts with pk_live_). It is safe to publish: it can only
// introduce players to each other. In the Metered dashboard the key needs Subscribe, Publish, Presence AND Send
// ticked, and its channel pattern must allow CHANNEL_PREFIX + "*" (for example  oma-night-shift/*).
export const METERED_KEY = 'pk_live_c124d4f32455eacd2e738482ce53c7f2358d0046';
export const CHANNEL_PREFIX = 'oma-night-shift/';

// Files stored in parts (name.part0, name.part1, ...): file name -> number of parts. Empty inside the Claude artifact.
export const SPLIT = {"data_ground_bin_gz.png": 6, "data_buildings_bin_gz.png": 4};
