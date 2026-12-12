# Weibo Toolkit

Track who you follow and who follows you, keep private notes, and save one-to-one chats as Markdown. Weibo Toolkit is a desktop userscript with a Chinese interface.

**[Install from Greasy Fork](https://greasyfork.org/scripts/591269-weibo-toolkit-friend-radar)** · [Download from GitHub](https://github.com/Berunkasuteru/weibo-toolkit/releases/latest/download/weibo-toolkit.user.js) · [Release notes](https://github.com/Berunkasuteru/weibo-toolkit/releases/latest) · [Report an issue](https://github.com/Berunkasuteru/weibo-toolkit/issues)

## Get started

1. Install [Tampermonkey](https://www.tampermonkey.net/) or a compatible userscript manager. Add **Weibo Toolkit - Friend Radar** from Greasy Fork or GitHub.
2. Sign in to [Weibo](https://weibo.com/) and refresh. Open **Weibo Toolkit** from the bottom-right corner or the userscript menu. Refresh again if you switch accounts.
3. Select **一键全部更新** to save your first snapshots. Later scans show what changed. **回看上次手动更新** reopens the latest manual result until you refresh or close the tab.

Tested with Tampermonkey on desktop Chrome, Edge, Vivaldi, and Firefox. Mobile Safari, iPhone, and iPad are unsupported.

## Tools

| On screen | What you can do |
| --- | --- |
| **关系雷达** | Track follows, follow-backs, and name changes. Filter events or export your following list. |
| **粉丝变化** | Compare follower snapshots and export matching changes as CSV or Markdown. |
| **粉丝体检** | Filter followers locally, save filters, and export matching removal records as CSV. |
| **友人档案** | Save notes and tags by UID, even before your first scan. They stay with the account when its name changes. |
| **浏览体验** | Hide sidebar cards or promoted posts, expand long posts, and track usage. All are off by default. |
| **导出 Markdown** | Save the active conversation from the chat window at `api.weibo.com/chat*`. |

> **Review the list before removing followers.** This is the only action that changes relationships on Weibo, and the toolkit cannot undo it.
>
> Bulk selection skips mutual follows in the snapshot and, when notes are readable, accounts with notes. Batches handle up to 200 accounts, wait about three seconds between requests, and stop on a failed or uncertain result.

## Data and privacy

Your userscript manager stores notes, snapshots, and history locally. Scans and chat exports read from Weibo. The toolkit has no server, telemetry, or cloud sync.

**Snapshots** reflect only the accounts Weibo returns. A missing entry alone cannot confirm an unfollow or a block. Optional automatic scans run when due on page load or refresh (24 hours to 15 days). They never remove followers.

**Update in place** to keep your data. Before reinstalling, clearing storage, or switching devices, choose **导出备份**. Keep the plain-text JSON file private. **恢复备份** checks the account and previews which records it will replace.

Backup v4 covers both lists and their histories, notes, the removal log, filter presets, usage statistics, and profile visits. You can also restore v1–v3 backups.

## Development

Edit the modules in [`src/`](src/). The [build script](scripts/build-userscript.mjs) joins them in order. The build and [offline tests](tests/) require only Node.js.

```sh
node scripts/build-userscript.mjs --write  # Rebuild after editing src/
node tests/run.js                         # Verify the build and run the offline tests
```

Use `node scripts/build-userscript.mjs --check` for a byte-for-byte comparison without writing files.

---

[Release checklist](docs/RELEASE_CHECKLIST.md) · [Release archive](docs/releases/) · Greasy Fork ([English](docs/GREASYFORK_DESCRIPTION.md) / [简体中文](docs/GREASYFORK_DESCRIPTION.zh-CN.md)) · [Mozilla Public License 2.0](LICENSE)
