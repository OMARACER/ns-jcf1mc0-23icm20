# OMA NIGHT SHIFT

Night racing through Rotterdam, for up to 8 players in the browser.

## Put it online (GitHub Pages)

1. On github.com, create a new repository (for example `oma-night-shift`). Public is needed for free GitHub Pages.
2. In the empty repository, choose **uploading an existing file**, and drag in everything from this folder
   (all files and the `audio`, `fx` and `veh` folders). Commit.
3. Go to **Settings → Pages**, set Source to **Deploy from a branch**, branch **main**, folder **/ (root)**, and save.
4. After a minute the game runs at `https://<your-name>.github.io/<repository>/`.

## Racing with friends

Open the game, choose **Create race**, and send the link (it ends in `#race-xxxxx`). Anyone with the link can join;
no accounts are needed.

Players are introduced by Metered Realtime (key in `config.js`) and then race over direct connections between
their browsers, with Metered's Open Relay as a fallback on strict networks. In the Metered dashboard the key needs
Subscribe, Publish, Presence and Send ticked, and a channel pattern that allows `oma-night-shift/*`.
