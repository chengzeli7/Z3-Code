# Z3 Code app icons

The full-resolution portrait is [z3-code.jpg](prod/app-icon.icon/Assets/z3-code.jpg).
Keep the original JPEG in each self-contained Icon Composer project under
`assets/{dev,nightly,prod}/app-icon.icon` and
`apps/mobile-nitro/ios/ReactNitro/AppIcon.icon`. Replace all four copies together.

Run `vp run icons:export` on macOS with Icon Composer 2 or newer, then
`vp run icons:check` to compare the generated files without modifying them.
Set `ICON_COMPOSER_TOOL` to the full path of the Icon Composer executable
(`Icon Composer.app/Contents/Executables/ictool`) to override discovery.

- Icon Composer renders iOS using design generation 26.
- The macOS PNG centers an 824 px superellipse on a transparent 1024 px canvas.
  The desktop launcher and release build use sips and iconutil to generate the
  16, 32, 128, 256 and 512 pt icons at 1× and 2×. Refresh the checked-in
  `apps/desktop/resources/icon.icns` from the production macOS PNG using the
  same iconset sizes and `iconutil -c icns`.
- Linux, Windows, Web, docs and marketing use rounded artwork. Apple touch
  icons are opaque so the system can apply its mask. The web public directory
  uses the development exports until the channel-specific build step.

Run `vp run icons:export:android` to update the Android adaptive icons.
The 432 px foreground includes a parallax margin around the portrait.
Android applies the launcher mask and can tint the separate monochrome layer.
