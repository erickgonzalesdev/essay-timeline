{ pkgs }:
# Remotion ships its own dynamically-linked Chrome Headless Shell, FFmpeg and
# compositor binaries, which NixOS cannot execute directly. This FHS shell
# provides a conventional glibc layout plus the shared libraries those
# binaries expect. Used by both ./flake.nix and ./shell.nix.
(pkgs.buildFHSEnv {
  name = "essay-timeline";

  targetPkgs = p:
    with p; [
      nodejs_22
      # pnpm_11+ understands the `pmOnFail: ignore` workspace setting;
      # fall back to the default pnpm on older nixpkgs (inside FHS even a
      # downloaded pnpm would run, so the fallback is still safe).
      (p.pnpm_11 or p.pnpm)
      git
      curl

      # Runtime libraries for Remotion's Chrome Headless Shell / FFmpeg.
      alsa-lib
      atk
      at-spi2-atk
      at-spi2-core
      bzip2
      cairo
      cups
      dbus
      expat
      fontconfig
      freetype
      glib
      gtk3
      libdrm
      libgbm
      libpng
      libx11
      libxcb
      libxcomposite
      libxdamage
      libxext
      libxfixes
      libxkbcommon
      libxrandr
      libxshmfence
      mesa
      nspr
      nss
      pango
      stdenv.cc.cc.lib
      systemd
      wayland
      zlib
    ];

  runScript = "bash";

  profile = ''
    export PNPM_HOME="$HOME/.local/share/pnpm"
    export PATH="$PNPM_HOME:$PATH"
  '';
}).env
