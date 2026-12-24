cask "monghoul" do
  arch arm: "aarch64", intel: "x64"

  # The last version this cask was checked against. Bring it and both checksums up to the release
  # before a submission: packaging/README.md, "On every release".
  version "1.12.2"
  sha256 arm:   "c391a21c2752e5172a2d5501c35765d44851a3f42c021b0d4496e64b59b7a0b3",
         intel: "899e787c911f33e9d5f9041e8301d5fbac3b716dd583f5e0bf54b9199c3c3601"

  url "https://github.com/Kontsedal/monghoul-public/releases/download/v#{version}/Monghoul_#{version}_#{arch}.dmg",
      verified: "github.com/Kontsedal/monghoul-public/"
  name "Monghoul"
  desc "Desktop client for MongoDB, PostgreSQL, ClickHouse, SQLite, and Redis or Valkey"
  homepage "https://monghoul.com/"

  livecheck do
    url :url
    strategy :github_latest
  end

  depends_on macos: ">= :big_sur"

  app "Monghoul.app"

  zap trash: [
    "~/Library/Application Support/com.monghoul.app",
    "~/Library/Caches/com.monghoul.app",
    "~/Library/HTTPStorages/com.monghoul.app",
    "~/Library/Preferences/com.monghoul.app.plist",
    "~/Library/Saved Application State/com.monghoul.app.savedState",
    "~/Library/WebKit/com.monghoul.app",
  ]
end
