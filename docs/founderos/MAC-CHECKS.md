# Mac checks for the visual quality bar (W03-31)

These checks need a window you can see, so the build can't run them: headless Chromium draws in software, and macOS never presents a hidden Electron window. You run them on your Mac, when you choose. Nothing here is automated.

**Which build.** Use the P1 packaged build (W02-22), started against the local stack with `make fos-app-packaged` (W02-21), unless a check says `make fos-app`. Until W02-21 lands, start the packaged app by hand with the stack up:

```sh
FOUNDEROS_API_URL=http://127.0.0.1:8801 desktop/out/FounderOS-darwin-arm64/FounderOS.app/Contents/MacOS/FounderOS
```

**How to record.** One row per check in `BUILD-LOG.md`, in this shape (the build is the commit you ran, `git rev-parse --short HEAD`):

| Item | State | Date | Proof |
|---|---|---|---|
| W03-31 M-01 | done | 2026-11-30 | macOS 27.0.1, build `abc1234`: White pass, Grey pass, reopen on White pass |

A failed check reopens its item: M-01 reopens W02-18, M-02 and M-06 reopen W03-01 to W03-04, M-04 reopens W02-07, W02-08 and W02-17, M-05 reopens W02-02, W02-05 and W02-22, M-07 reopens W02-24. Tell the build which step failed and what you saw.

**Before L-W03-1 lands** (the kit release that takes frost off cards), M-02, M-03 and M-06 are expected to fail on the build as it is. Settings, Appearance, Reduce transparency is the stopgap: it measured 0 dropped frames. Run them again on the build with kit v1.1.0.

---

## M-01 Window background on live resize

Cause 3, W02-18.

1. Run `make fos-app-packaged`.
2. Settings, Appearance, Ground: White.
3. Drag the window's bottom right corner in fast circles for 5 seconds, out to nearly full screen and back to the smallest size the window allows.
4. Pass: no dark strip ever shows at the right or bottom edge.
5. Set the ground to Grey and repeat step 3. Pass: any strip you see is the ground's own grey, never black or white.
6. Set the ground back to White and quit. Open the app again. Pass: the window is white from the first frame, never black.

Record: pass or fail for White, Grey and the reopen, and your macOS version.

## M-02 Notifications outline flicker

Causes 2 and 4.

1. Have at least 3 unread notifications, so the bell shows its dot. If there are none, run the check anyway and write "0 unread".
2. Go to Connections on Grey. Click the bell, wait for the sheet, press Esc. Do it 5 times, watching the cards to the left of the sheet.
3. Pass: no card outline or ring blinks, dims and comes back, or redraws. The page only dims smoothly under the sheet.
4. Repeat steps 2 and 3 on White.
5. Close the sheet and leave the window alone for 10 seconds, watching the bell's dot. Pass (after L-W03-2): it breathes 3 times, then rests.

Record: pass or fail per ground, and the unread count.

## M-03 Frame rate on the real GPU

Causes 1 and 4.

1. Run `make fos-app`. In the window press Cmd+Option+I, then Cmd+Shift+P, type "Show Rendering", press Enter, and tick **Frame Rendering Stats**.
2. Go to Connections. Scroll top to bottom with the trackpad at a normal speed for 5 seconds. Note the meter's frame rate and its share of dropped or partial frames.
3. Drag the window's corner for 5 seconds. Note the same two numbers.
4. Open and close Notifications 3 times. Note them again.
5. Pass: during the scroll and the sheet, the frame rate is at least 95 % of your display's refresh rate (57 on a 60 Hz screen, 114 on a 120 Hz ProMotion screen) with no more than 3 % dropped or partial. During the resize, at least 85 %.

Record: the six numbers and your display's refresh rate. If you still have an older build, record its six numbers too, for comparison.

## M-04 Traffic lights, the logo and the drag

W02-07, W02-08, W02-17.

1. Packaged app, sidebar expanded, zoom at 100 % (Cmd+0).
2. Take a screenshot of the top left corner (Cmd+Shift+4, drag over it). Open it in Preview with the Inspector and measure the lights' vertical centre and the top bar's vertical centre (half its height). Pass: within 2 screenshot pixels (1 point) of each other; all three buttons fully inside the window's rounded corner; the FounderOS mark below the buttons, with clear space between them.
3. Measure one button's height in points and write it down. If it isn't 14, W02-08's `buttonHeight` changes to your number.
4. Drag the window by empty space in the top bar, then by the top strip of the sidebar. Pass: it moves both times. Then click each top bar control (sidebar toggle, chat dock toggle, bell, search). Pass: each works on the first click.
5. Press Cmd+= three times. Pass: the zoom stops at 150 %, and the lights stay on the top bar's centre line at each step. Press Cmd+- three times. Pass: it stops at 100 %.
6. Collapse the sidebar. Pass: the breadcrumb starts clear of the lights.

Record: pass or fail per step, and the button height.

## M-05 The app icon

W02-02, W02-05, W02-22.

1. Open the P1 DMG from `desktop/out/make/`, drag FounderOS to Applications, and start it from there with the stack up.
2. Look at its icon in the DMG's window, in Finder's Applications folder (and Get Info), in the Dock, in the Cmd+Tab switcher, and in the menu bar.
3. Pass: the real FounderOS mark everywhere, never the "F". In the Dock, the switcher and Finder it fills the standard rounded tile and isn't shown shrunk inside a grey fallback tile. The menu bar mark follows the menu bar's light or dark look.

Record: pass or fail per place, and your macOS version. A grey fallback tile starts W02's Q-W02-2 (an Icon Composer file from you).

## M-06 Hover and scroll on Grey and White

Causes 1 and 6.

1. Packaged app, Connections, Grey. Move the pointer slowly across 12 cards, then scroll to the bottom of the page and back.
2. Pass: no card ring or outline flashes on hover or scroll, and the shadows under the cards in "Browse by category" are soft all the way round, with no straight cut off line.
3. Repeat on White, where a cut shadow shows most.

Record: pass or fail per ground.

## M-07 Clicks after dragging the window

W02-24. On 2026-11-23 the window stopped taking clicks after a drag (`Window move completed without beginning` in the log). The native move happens in AppKit before Chromium sees it, so a hidden test window can't reproduce it; the build only has a watchdog that recovers a frozen window.

1. Packaged app, Home. Drag the window by the top bar 20 times: short drags, long drags, and a few quick flicks that barely move.
2. After every 5 drags, click 5 different things: a sidebar item, the bell (then Esc), the search field, a card's button, the sidebar toggle.
3. Pass: all 20 clicks register on the first try, and the window never needs a relaunch. If the window ever stops taking clicks, wait 5 seconds: the watchdog should reload it on the same screen. Note whether it did.

Record: pass or fail, how many clicks missed, and whether the watchdog had to step in.
