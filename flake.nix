{
  description = "A real browser running inside the terminal";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  # .github/workflows/nix.yml builds terminal-browser on every push and pushes it here.
  nixConfig = {
    extra-substituters = [ "https://tau.cachix.org" ];
    extra-trusted-public-keys = [ "tau.cachix.org-1:tqAThmpvqthNsfMUwRlljsDKPW8147I/+yzRVZnxKsA=" ];
  };

  outputs = { self, nixpkgs }:
    let
      systems = [
        "aarch64-linux"
        "x86_64-linux"
        "aarch64-darwin"
      ];
      forAllSystems = nixpkgs.lib.genAttrs systems;
    in
    {
      packages = forAllSystems (system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          inherit (pkgs) lib stdenv;
          isDarwin = stdenv.hostPlatform.isDarwin;

          target = {
            aarch64-linux = "linux-arm64";
            x86_64-linux = "linux-x64";
            aarch64-darwin = "darwin-arm64";
          }.${system};

          # pixel pins its patched electron here; scripts/postinstall.mjs downloads the same zip.
          electronVersion = (lib.importJSON ./pixel/packages/pixel/package.json).config.electron;
          # From SHASUMS256.txt of the electron-v<version> release.
          electronHashes = {
            linux-arm64 = "eb749b1cecf9709b6c3a13be4d6901abeefedb157671be02e5f17a5e40fa4498";
            linux-x64 = "7cc751b0f9e47889683984235c1704ce2ec2c4327a803c741349fbe033236458";
            darwin-arm64 = "d24184ebd06ef9e97a22e67053dfba71ddfc7648affa8c419fceb4c3bc88fd4c";
          };

          electronTypes = pkgs.fetchurl {
            url = "https://github.com/zenbu-labs/terminal-browser/releases/download/electron-v${electronVersion}/electron.d.ts";
            sha256 = "b94b8332ee7a692488d4460e4e048882e3f93464d6768d785566ab7f50b66504";
          };

          # The version scripts/release.sh installs; it has no dependencies.
          electronFuses = pkgs.fetchzip {
            url = "https://registry.npmjs.org/@electron/fuses/-/fuses-2.1.3.tgz";
            hash = "sha256-vnwbzSUoZanoxXyCUmn2pljReBRnQSFSDR4AOKHNxFA=";
          };

          electronLibPath = lib.makeLibraryPath (with pkgs; [
            alsa-lib at-spi2-atk cairo cups dbus expat gdk-pixbuf glib gtk3 gtk4 nss nspr
            libx11 libxcb libxcomposite libxdamage libxext libxfixes libxrandr libxkbfile
            pango pciutils stdenv.cc.cc systemd libnotify pipewire libsecret libpulseaudio
            speechd-minimal libdrm libgbm libxkbcommon libxshmfence libGL vulkan-loader
          ]);

          # The patched electron laid out as scripts/release.sh ships it under electron/.
          electron = stdenv.mkDerivation {
            pname = "terminal-browser-electron";
            version = electronVersion;
            src = pkgs.fetchurl {
              url = "https://github.com/zenbu-labs/terminal-browser/releases/download/electron-v${electronVersion}/electron-v${electronVersion}-${target}.zip";
              sha256 = electronHashes.${target};
            };
            nativeBuildInputs = [ pkgs.unzip pkgs.nodejs ] ++ lib.optionals isDarwin [ pkgs.rcodesign ];
            dontUnpack = true;
            # Stripping or patching would break the code signatures on macOS.
            dontFixup = true;
            installPhase = ''
              runHook preInstall
              unzip -q $src -d $out
            '' + (if isDarwin then ''
              app=$out/terminal-browser.app
              mv $out/Electron.app $app
              mv $app/Contents/MacOS/pixel $app/Contents/MacOS/terminal-browser
              sed -i \
                -e 's|<string>pixel</string>|<string>terminal-browser</string>|' \
                -e 's|<string>dev.zenbu.pixel</string>|<string>dev.zenbu.terminal-browser</string>|' \
                $app/Contents/Info.plist
              node ${electronFuses}/dist/bin.js write --app $app EnableCookieEncryption=on
              rcodesign sign $app
            '' else ''
              patchelf \
                --set-interpreter "$(cat $NIX_CC/nix-support/dynamic-linker)" \
                --set-rpath "${electronLibPath}:$out" \
                $out/pixel $out/chrome_crashpad_handler
              ln -sf ${lib.getLib pkgs.vulkan-loader}/lib/libvulkan.so.1 $out/libvulkan.so.1
              node ${electronFuses}/dist/bin.js write --app $out/pixel EnableCookieEncryption=on
            '') + ''
              runHook postInstall
            '';
          };

          # The @zenbu-labs/pixel-native-<target> package that scripts/build-native.mjs builds.
          pixelNative = pkgs.rustPlatform.buildRustPackage {
            pname = "pixel-native";
            version = "0.1.0";
            src = ./pixel/engine;
            cargoLock.lockFile = ./pixel/engine/Cargo.lock;
            cargoBuildFlags = [ "-p" "pixel-node" ];
            # openh264 assembles its x86 kernels with nasm.
            nativeBuildInputs = [ pkgs.nasm ] ++ lib.optionals isDarwin [ pkgs.swift ];
            doCheck = false;
            postInstall = ''
              mv $out/lib/libpixel_node${stdenv.hostPlatform.extensions.sharedLibrary} $out/pixel.node
              rm -r $out/lib
            '' + lib.optionalString isDarwin ''
              swiftc -O -target arm64-apple-macos11 \
                crates/pixel-kitty/native-scroll-helper.swift -o $out/native-scroll-helper
            '';
          };
        in
        {
          default = self.packages.${system}.terminal-browser;
          terminal-browser = stdenv.mkDerivation (finalAttrs: {
            pname = "terminal-browser";
            version =
              let d = self.lastModifiedDate or "19700101000000";
              in "0-unstable-${builtins.substring 0 4 d}-${builtins.substring 4 2 d}-${builtins.substring 6 2 d}";
            src = lib.cleanSource ./.;

            pnpmDeps = pkgs.fetchPnpmDeps {
              inherit (finalAttrs) pname version src;
              pnpm = pkgs.pnpm_10;
              fetcherVersion = 4;
              hash = "sha256-hrvEZjI515ULFMvqNTpxjUa9a0x0/RwEcWjC2DUYvIw=";
            };

            nativeBuildInputs = [ pkgs.nodejs_22 pkgs.pnpm_10 pkgs.pnpmConfigHook ];

            postPatch = ''
              patchShebangs scripts
              mkdir -p pixel/packages/pixel/electron
              cp ${electronTypes} pixel/packages/pixel/electron/electron.d.ts
            '';

            # Mirrors the staging in scripts/release.sh.
            buildPhase = ''
              runHook preBuild
              stage=$PWD/stage
              mkdir -p $stage/{bin,cli/dist,browser/dist,scripts,assets/fonts,assets/react-grab,assets/search}
              pnpm --filter @zenbu-labs/pixel build
              scripts/bundle.sh cli/src/main.ts $stage/cli/dist/main.js
              scripts/bundle.sh browser/src/main.tsx $stage/browser/dist/main.js
              cp scripts/apparmor.sh $stage/scripts/
              scripts/generate-skill.sh
              cp -R skill/build $stage/skills
              cp assets/fonts/JetBrainsMono-Regular.ttf $stage/assets/fonts/
              scripts/copy-react-grab.sh
              cp assets/react-grab/* $stage/assets/react-grab/
              cp assets/search/* $stage/assets/search/
              runHook postBuild
            '';

            installPhase =
              let
                root = "${placeholder "out"}/lib/terminal-browser";
                electronExe = if isDarwin then "terminal-browser.app/Contents/MacOS/terminal-browser" else "pixel";
              in
              ''
                runHook preInstall
                mkdir -p $out/lib $out/bin
                cp -R stage ${root}
                native=${root}/browser/node_modules/@zenbu-labs/pixel-native-${target}
                mkdir -p $native ${root}/agent-browser/bin
                cp pixel/packages/native/${target}/package.json ${pixelNative}/* $native/
                ln -s ${electron} ${root}/electron
                ln -s ${lib.getExe pkgs.agent-browser} ${root}/agent-browser/bin/agent-browser
                echo nix-${self.shortRev or "dirty"} > ${root}/VERSION
                # No release channel is published under this name, so update checks stay quiet.
                echo nix > ${root}/CHANNEL
                cat > ${root}/bin/terminal-browser <<EOF
                #!/bin/sh
                export TERMINAL_BROWSER_DIST_ROOT=${root}
                export ELECTRON_RUN_AS_NODE=1
                exec ${root}/electron/${electronExe} ${root}/cli/dist/main.js "\$@"
                EOF
                chmod +x ${root}/bin/terminal-browser
                ln -s ${root}/bin/terminal-browser $out/bin/terminal-browser
                runHook postInstall
              '';

            dontStrip = true;

            passthru = { inherit electron pixelNative; };

            meta = {
              description = "A real browser running inside the terminal";
              homepage = "https://github.com/zenbu-labs/terminal-browser";
              license = lib.licenses.mit;
              mainProgram = "terminal-browser";
              platforms = systems;
            };
          });
        });

      checks = forAllSystems (system: {
        default = self.packages.${system}.terminal-browser;
      });
    };
}
