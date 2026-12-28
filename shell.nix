# Non-flake fallback: `nix-shell` (requires <nixpkgs> in NIX_PATH).
{ pkgs ? import <nixpkgs> { } }:
import ./nix/dev-shell.nix { inherit pkgs; }
