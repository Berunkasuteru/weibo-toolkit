# Live release checklist

Before publishing, sign in to [Weibo](https://weibo.com/) on desktop. Use test data you can edit and keep exported files private.

> **Preview only.** Cancel follower removals and leave the restore preview without confirming.

## Home and updates

- [ ] Open **Weibo Toolkit** at the bottom right. At full and half width, check that **一键全部更新**, four tool cards, and **备份与设置** fit without clipping or horizontal scrolling.
- [ ] Press `Escape`. Focus returns to the launcher.
- [ ] Open **全局搜索**. Search by nickname, UID, note, and tag. Open a timeline and return. The query and selection remain.
- [ ] Open the toolkit in two tabs and save a note in one. Home in the other tab refreshes, and an open list offers **刷新视图**.
- [ ] Start **一键全部更新**. The toolkit scans the following list first, then followers. Individual update buttons stay disabled.
- [ ] Cancel each step on separate runs. Cancelling step one preserves both snapshots. Cancelling step two keeps the new following list and previous follower list.
- [ ] Close the panel mid-scan. Home offers **查看进度** during the scan and **查看结果** after background completion.
- [ ] View the result. **回看上次手动更新** reopens it without rescanning.

## Relationships and followers

- [ ] In **关系雷达 → 查看事件**, filter by type and unread status. Search by nickname, UID, and note. Mark events as read from cards and details. Check focus, filters, and scroll position on return.
- [ ] Filter **粉丝变化** by type and note. Check the export count and hidden clear-all action. Compare CSV and Markdown exports with matching rows.
- [ ] Search **关系概览** by note text and tag. Verify that CSV and Markdown contain only matching accounts.

## Friend notes

- [ ] Visit another user’s `/u/<UID>` profile and save a test note in **友人档案**.
- [ ] Try invalid and valid IDs in **按 UID 新建/查看档案**. Verify the error and the account shown. Check filtered CSV and Markdown exports.
- [ ] Edit a note, select **关闭**, and decline to discard the draft. Edits remain.
- [ ] Enable **在信息流显示友人档案**. Look for solid bookmarks on authors with notes and dots for nickname history. In light and dark themes, cards fit the viewport without shifting the feed.

## Browsing and usage

- [ ] Toggle each **浏览体验 → 净化** switch. Check that elements hide and return. Pick a sidebar card by keyboard and undo the change.
- [ ] Enable **隐藏信息流中的推广内容**. Scroll several screens and check for jumps or gaps.
- [ ] Enable **显示主页小档案**. Visit another profile and check local details and visit counts.
- [ ] Enable **记录网页版使用统计** and check today’s figures in **查看微博计步器**. Restore the original settings.

## Follower review

- [ ] Filter **粉丝体检** by note presence, tag, minimum follower and post counts, and registration cutoff. Sort each count descending. Missing values come last.
- [ ] Save a preset, reset filters, then reapply it.
- [ ] Try **选择当前页** and **按顺序选满** across pages. Verify skip notices and exclusions for mutual follows and accounts with readable notes.
- [ ] In **移除记录**, search by UID or nickname. If records exist, compare the CSV count and contents with the matches. Check filters, page, and scroll position on return.
- [ ] Preview **移除粉丝** on a card and **预览移除** for a selection. Check names, batch count, and warnings. Focus starts on **取消**. **Cancel both previews.**

## Private messages

- [ ] Open a one-to-one chat at `https://api.weibo.com/chat*`. **导出 Markdown** matches the theme and leaves native buttons visible.
- [ ] Export a short test chat. Check the participant name or UID in the filename and compare the Markdown with the conversation.
- [ ] Start another export and switch chats while the toolkit reads messages. Reading stops and the new chat shows no result from the previous chat.

## Backup and restore

- [ ] Select **导出备份**. Verify the account UID and backup version (v4) in the JSON file.
- [ ] Open the file with **恢复备份**. Check snapshot and event counts, notes, removal records, presets, profile records, and the latest usage date against the JSON. Verify that empty sections are marked as empty.
- [ ] Choose **← 返回**. Leave **确认完整替换** untouched.
