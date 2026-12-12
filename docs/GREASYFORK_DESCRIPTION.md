# Weibo Toolkit

Track who you follow and who follows you, keep private notes, and export chats on desktop Weibo. The interface is in Chinese.

## First steps

1. Install this script with [Tampermonkey](https://www.tampermonkey.net/) or a compatible userscript manager.
2. Sign in to [Weibo](https://weibo.com/) and refresh. Open **Weibo Toolkit** from the bottom-right corner or the userscript menu. Refresh again if you switch accounts.
3. Select **一键全部更新** to save your first snapshots. Later scans show what changed. Weibo may return only part of a list, so a missing account alone cannot confirm an unfollow.

Tested with Tampermonkey on desktop Chrome, Edge, Vivaldi, and Firefox. Mobile Safari, iPhone, and iPad are unsupported.

## What you can do

- **关系雷达** and **粉丝变化** let you filter changes and export matching records as CSV or Markdown.
- **友人档案** keeps notes and tags tied to account IDs even when names change. Look up a UID or show notes on profiles and in the feed.
- **粉丝体检** filters followers locally by notes, tags, counts, and dates. Search the removal log and export matches as CSV.
- **浏览体验** lets you hide sidebar cards and promoted posts, expand long posts, and track usage. All are off by default.
- **导出 Markdown** saves the active one-to-one chat at `api.weibo.com/chat*`. Stay in the chat until the export finishes.

## Before you remove followers

**Review the names before confirming.** Removing followers is the only action that changes relationships on Weibo, and the toolkit cannot undo it.

Bulk selection skips mutual follows in the snapshot and, when notes are readable, accounts with notes. Batches handle up to 200 accounts, wait about three seconds between requests, and stop on a failed or uncertain result without retrying.

## Your data

Your userscript manager stores your records locally. Scans and chat exports read from Weibo. There is no toolkit server, telemetry, or cloud sync.

Update in place to keep your data. Before reinstalling, clearing storage, or switching devices, use **导出备份**. Keep the plain-text JSON file private. **恢复备份** previews which records it will replace for the signed-in account.

[Source](https://github.com/Berunkasuteru/weibo-toolkit) · [Release notes](https://github.com/Berunkasuteru/weibo-toolkit/releases) · [Report an issue](https://github.com/Berunkasuteru/weibo-toolkit/issues) · [MPL 2.0](https://www.mozilla.org/MPL/2.0/)
