# Homebrew Cask for Monocode Native (bubb4rd/monocode fork).
#
# Managed by `scripts/release-fork-macos.mjs`. Publish to `bubb4rd/homebrew-tap`
# under `Casks/monocode-native.rb`, after which users install with:
#
#   brew install --cask bubb4rd/tap/monocode-native
#
cask "monocode-native" do
  version "0.16.0-fork.13"
  sha256 "1d5bf5b3378cb42d8c8fb307176821283106d1dc0137b671d4b82b223c95089e"

  url "https://github.com/bubb4rd/monocode/releases/download/fork-v#{version.sub("-fork.", "-")}/MonocodeNative_#{version}_aarch64.dmg"
  name "Monocode Native"
  desc "Native Rust + GPUI desktop app for coding agents"
  homepage "https://github.com/bubb4rd/monocode"

  livecheck do
    url :url
    regex(/^fork-v(\d+(?:\.\d+)+)-(\d+)$/i)
    strategy :github_latest do |json, regex|
      match = json["tag_name"]&.match(regex)
      next if match.blank?

      "#{match[1]}-fork.#{match[2]}"
    end
  end

  auto_updates true
  depends_on arch: :arm64
  depends_on macos: ">= :sonoma"

  app "Monocode Native.app"
  binary "#{appdir}/Monocode Native.app/Contents/Resources/bin/monocode", target: "monocode"

  uninstall quit: "dev.usemono.gpui"

  zap trash: [
    "~/Library/Caches/dev.usemono.gpui",
    "~/Library/Preferences/dev.usemono.gpui.plist",
    "~/Library/Saved Application State/dev.usemono.gpui.savedState",
  ]
end
