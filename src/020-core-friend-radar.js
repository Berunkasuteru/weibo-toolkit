
  const ENDPOINT = "/ajax/friendships/friends";
  const REQUEST_DELAY_MS = 750;
  const OBJECT_URL_REVOKE_DELAY_MS = 1000;
  const MAX_REQUESTS = 500;
  const APP_VERSION = "0.15.0";
  const SCHEMA_VERSION = 1;
  const STORAGE_PREFIX = "weiboToolkit.friendRadar.v1.";
  const FOLLOWER_SNAPSHOT_SCHEMA_VERSION = 1;
  const FOLLOWER_SNAPSHOT_STORAGE_PREFIX =
    "weiboToolkit.followerSnapshot.v1.";
  const FOLLOWER_PAGE_SIZE = 20;
  const FOLLOWER_REQUEST_DELAY_MS = 500;
  const FOLLOWER_MAX_DATA_PAGES = 500;
  const FOLLOWER_MAX_TERMINAL_VERIFICATION_REQUESTS = 1;
  const FOLLOWER_COMPLETION = "COMPLETE_API_VISIBLE";
  const FOLLOWER_REMOVE_ENDPOINT = "/ajax/profile/destroyFollowers";
  // Temporary reconciliation state for removals this Toolkit itself performed and
  // validated. It is not a removal history: it holds only a UID and the moment
  // the success was validated, it is consumed by the next successful Snapshot,
  // and it expires on its own.
  const FOLLOWER_REMOVAL_PENDING_SCHEMA_VERSION = 1;
  const FOLLOWER_REMOVAL_PENDING_STORAGE_PREFIX =
    "weiboToolkit.followerRemovalPending.v1.";
  const FOLLOWER_REMOVAL_PENDING_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const FOLLOWER_FILTER_STATE = Object.freeze({
    TRUE: "TRUE",
    FALSE: "FALSE",
    UNKNOWN: "UNKNOWN",
  });
  const FOLLOWER_EVENT = Object.freeze({
    VISIBLE_FOLLOWER_ADDED: "VISIBLE_FOLLOWER_ADDED",
    VISIBLE_FOLLOWER_DISAPPEARED: "VISIBLE_FOLLOWER_DISAPPEARED",
  });
  const FOLLOWER_EVENT_LABELS = Object.freeze({
    [FOLLOWER_EVENT.VISIBLE_FOLLOWER_ADDED]: "新增到API可见粉丝",
    [FOLLOWER_EVENT.VISIBLE_FOLLOWER_DISAPPEARED]:
      "从API可见粉丝中消失",
  });
  const BACKUP_FORMAT = "weibo-toolkit.friend-radar";
  // v1 carried Friend Radar durable state only. v2 adds the Follower Snapshot
  // durable state as a sibling field; v3 adds the user's hand-written Friend
  // Notes the same way. Each version covers exactly the modules it names, so v1
  // and v2 files stay restorable forever and never touch what they predate.
  const BACKUP_VERSION = 4;
  const SUPPORTED_BACKUP_VERSIONS = Object.freeze([1, 2, 3, 4]);
  const BACKUP_MIME = "application/json;charset=utf-8";
  const AUTO_INTERVAL_PREFIX = "weiboToolkit.friendRadar.autoInterval.v1.";
  const AUTO_ATTEMPT_PREFIX = "weiboToolkit.friendRadar.autoAttempt.v1.";
  const AUTO_OUTCOME_PREFIX = "weiboToolkit.friendRadar.autoOutcome.v1.";
  const FOLLOWER_AUTO_INTERVAL_PREFIX =
    "weiboToolkit.followerSnapshot.autoInterval.v1.";
  const FOLLOWER_AUTO_ATTEMPT_PREFIX =
    "weiboToolkit.followerSnapshot.autoAttempt.v1.";
  const FOLLOWER_AUTO_OUTCOME_PREFIX =
    "weiboToolkit.followerSnapshot.autoOutcome.v1.";
  const AUTO_STARTUP_DELAY_MS = 5000;
  const AUTO_ATTEMPT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
  const AUTO_STATUS_DURATION_MS = 5000;
  const AUTO_INTERVAL_HOURS = Object.freeze([0, 24, 48, 72, 168, 360]);
  const LAUNCHER_LABEL = "Weibo Toolkit";
  // Toolkit-level appearance preference, deliberately outside the versioned
  // Friend Radar state and outside backup v1.
  const THEME_KEY = "weiboToolkit.theme.v1";
  const DEFAULT_THEME = "system";
  const BROWSE_TAB_KEY = "weiboToolkit.ui.browseTab.v1";
  const HIDE_HOT_SEARCH_KEY = "weiboToolkit.page.hideHotSearch.v1";
  const HIDE_SUGGESTED_PEOPLE_KEY = "weiboToolkit.page.hideSuggestedPeople.v1";
  const HIDE_RIGHT_SIDEBAR_KEY = "weiboToolkit.page.hideRightSidebar.v1";
  const HIDE_TOP_RECOMMEND_KEY = "weiboToolkit.page.hideTopRecommend.v1";
  const HIDE_TOP_VIDEO_KEY = "weiboToolkit.page.hideTopVideo.v1";
  const PREFER_LATEST_FEED_KEY = "weiboToolkit.page.preferLatestFeed.v1";
  const HIDE_LATEST_RECOMMENDED_KEY =
    "weiboToolkit.page.hideLatestRecommended.v1";
  const STRONG_FEED_PROMOTION_FILTER_KEY =
    "weiboToolkit.page.strongFeedPromotionFilter.v1";
  const AUTO_EXPAND_LONG_POSTS_KEY =
    "weiboToolkit.page.autoExpandLongPosts.v1";
  const SHOW_PROFILE_EXTRAS_KEY =
    "weiboToolkit.page.showProfileExtras.v1";
  const PROFILE_VISIT_STORAGE_PREFIX =
    "weiboToolkit.profileVisits.v1.";
  const CHANGELOG_SEEN_VERSION_KEY =
    "weiboToolkit.ui.lastSeenChangelogVersion.v1";
  const USAGE_ENABLED_KEY = "weiboToolkit.usage.enabled.v1";
  const USAGE_CORNER_KEY = "weiboToolkit.usage.corner.v1";
  const USAGE_STORAGE_PREFIX = "weiboToolkit.usage.v1.";
  const USAGE_LOCK_PREFIX = "weibo-toolkit-usage-state-";
  const USAGE_STATE_VERSION = 1;
  const USAGE_INACTIVITY_MS = 60 * 1000;
  const USAGE_HEARTBEAT_MS = 10 * 1000;
  const USAGE_MAX_HEARTBEAT_GAP_MS = 15 * 1000;
  const USAGE_FLUSH_MS = 20 * 1000;
  const USAGE_POST_DWELL_MS = 800;
  const USAGE_POST_VISIBILITY_RATIO = 0.5;
  const USAGE_RETENTION_DAYS = 90;
  const USAGE_CORNER_ID = "wfr-usage-corner";
  const LATEST_FEED_SESSION_MARKER =
    "weiboToolkit.page.latestFeedNormalized.v1";
  const PAGE_PREFERENCE_STYLE_ID = "wfr-page-preferences-style";
  const LATEST_RECOMMENDED_HIDDEN_CLASS =
    "wfr-latest-recommended-hidden";
  const STRONG_FEED_PROMOTION_HIDDEN_CLASS =
    "wfr-strong-feed-promotion-hidden";
  const STRONG_FEED_PROMOTION_TAG_TEXTS = Object.freeze([
    "荐读",
    "广告",
    "推荐",
    "推广",
  ]);
  const AUTO_EXPAND_INTERSECTION_RATIO = 0.25;
  const PROFILE_EXTRAS_ID = "wfr-profile-extras";
  const WEIBO_MAIN_ORIGIN = "https://weibo.com";
  const AUTO_CHANGELOG_FROM_VERSION = "0.8.1";
  const NEW_YEAR_GREETING_VERSION = "0.15.0";
  // Local time; the window runs past the 2027 Spring Festival.
  const NEW_YEAR_GREETING_END = new Date(2027, 2, 1).getTime();
  const NEW_YEAR_CAT = [
    "　　　　　　 　 _y'\"￣￣￣￣｀＞'\"￣￣〉",
    "　<´￣￣∨´: : : : : : : : : : : : : : :.＼三〈",
    "　 ∨￣｀７: : : : : : : : : : : : ＼: : : :.:.∨j{’",
    "　　∨ｲ_/: : : : : : : : : :ﾊ: : : : :＼ : :.:.|八",
    ".　　 }从: : : : : :.＿＿/ .!ﾊ ＿＿ヾ: :.|ﾍ.i",
    ".　　 |: :.!: :.＞'\"　rﾍ　｀ヽ〈　　爪 ｀ヽ!:.:.|",
    ".　　 |: ∧:.｀ー──一'\"　｀ー─一''ﾉ∨",
    ".　　 |: ::∧: :.i.:|　　　(＿人＿)　 .／￣ ヽ",
    ".　　 |:.:/:∧: | ﾄ-z イ￣｀ヽ＿ イ{　　 　 .}",
    ".　　 Ⅳ从人ﾚﾍ∧　　　　.}　　　廴＿_,ノ",
    "　 　 　 　 　 　/　廴＿_,ノ 　 　　|",
    ".　　　　 　 　 /　　　　　　　 　 　.|",
  ].join("\n");
  const PROFILE_TAB_LABELS = Object.freeze([
    "精选",
    "微博",
    "视频",
    "音频",
    "相册",
  ]);
  const CHANGELOG_BY_VERSION = Object.freeze({
    "0.15.0": Object.freeze({
      added: Object.freeze([
        "关系时间线合并同一 UID 的关系雷达与粉丝变化记录，按观察时间排列并标明来源",
        "本次更新按账号汇总，可搜索曾用名、筛选有档案的人，再查看完整时间线或编辑档案",
        "全局搜索合并关注、粉丝、历史事件与友人档案，可按 UID、昵称、备注和标签查找",
        "粉丝体检新增快捷条件和可移除的筛选标签，批量预览可逐人核对 UID、取消选择并查看预计等待时间",
        "恢复备份前可按 UID 核对友人档案的增删、备注和标签差异，私人内容默认收起",
      ]),
      improved: Object.freeze([
        "更新整体配色与版式，关注用蓝色、粉丝用紫色标示，名单以细线分隔",
        "首页展示首次使用提示、正在进行的更新和本页最近一次手动更新摘要",
        "关注名单、关系事件、粉丝变化和友人档案采用紧凑布局，支持按历史昵称查找",
        "关系概览可直接筛选互关或单向关注，历史统计默认收起",
        "移除内容重复的「查看状态」页，相关信息可在首页、关系概览和更新结果中查看",
        "其他标签页更新数据后，首页和未读数同步刷新，已打开的名单可保留筛选并手动刷新",
        "手动更新显示已用时间，收起后可从右下角直接回到进度页",
      ]),
      fixed: Object.freeze([
        "部分关系数据无法读取时提示记录可能不完整，从时间线返回时保留列表位置和操作焦点",
        "切换账号或其他标签页恢复备份后，重新核对事件身份和档案版本，避免旧页面改动新记录",
      ]),
    }),
    "0.14.2": Object.freeze({
      added: Object.freeze([
        "为 Greasy Fork 提供简体中文脚本名称、简介和使用说明",
      ]),
    }),
    "0.14.1": Object.freeze({
      improved: Object.freeze([
        "调整面板标题、事件卡片字段和按钮文字的对齐，窄窗口下更新与回看按钮显示在说明下方",
        "按 UID 打开档案、展开粉丝体检筛选和加载更多结果时，键盘焦点跟随当前操作",
        "关系事件和关注名单按账号显示剩余数量，绘制列表时一次统计各账号的历史事件数",
        "粉丝变化翻页和导出复用筛选结果，移除记录按搜索结果导出并显示条数",
        "单个移除默认聚焦取消，批量移除的确认按钮旁保留不可自动恢复的提示",
      ]),
      fixed: Object.freeze([
        "普通单聊切换后会更新导出按钮，导出结果只在所属登录账号和会话中显示",
        "选择文件或读取私信时切换会话或登录账号会停止导出，文件写入期间显示保存状态",
        "导出列表及恢复备份写入前再次核对登录账号，拒绝恢复事件 ID 重复的备份",
        "关系事件标为已读后保留操作位置，关闭详情后不再因保存完成而重新弹出",
        "清除粉丝变化前再次核对登录账号，按观察时间刷新列表及对应的粉丝快照信息",
        "从友人档案返回粉丝变化时恢复卡片焦点，批量移除停止后将焦点移到结果",
      ]),
    }),
    "0.14.0": Object.freeze({
      added: Object.freeze([
        "可单独隐藏右栏「你可能感兴趣的人」，也可直接点选有标题的卡片来屏蔽，支持撤销和逐项恢复",
        "手动更新后可只看本次变化，关闭面板后也可从首页回看当前账号在本页的上一次手动更新",
        "首页未读数可直接打开未读关系事件，左下角新增 GitHub 与 Greasy Fork 项目入口",
      ]),
      improved: Object.freeze([
        "更新结果优先显示变化和失败原因，请求数、跨页重复与零变化项收进「扫描详情」",
        "关系事件的批量标记与导出跟随筛选，全部已读或没有匹配时可一键返回完整列表",
        "粉丝变化导出显示匹配条数，只在未筛选时提供清空全部记录的确认",
        "浏览体验记住上次打开的页签，保存失败和设置生效条件直接显示在对应开关旁",
      ]),
    }),
    "0.13.0": Object.freeze({
      added: Object.freeze([
        "首页新增“一键全部更新”，按顺序执行关系雷达与粉丝快照更新，支持两步进度、分步取消与合并结果页",
        "备份升级为 Backup v4，扩展覆盖移除记录、体检预设、使用统计与主页访问记录，兼容旧版 v1–v3 备份",
        "友人档案支持按 UID 直接新建或查看，并支持按当前筛选导出友人档案、关系概览及粉丝变化的 CSV / Markdown",
        "粉丝体检新增友人档案与标签筛选、粉丝数与微博数下限、注册时间截止及按粉丝数/微博数降序排序",
        "关系事件新增事件类型与仅看未读筛选，支持在事件卡片和详情页直接标为已读",
      ]),
      improved: Object.freeze([
        "关系事件、粉丝变化、关系概览及粉丝体检支持按友人档案内容与标签搜索，并在列表中展示档案摘要",
        "私信导出文件名自动附带已清洗的聊天对象昵称或 UID",
        "信息流友人档案入口固定为轻量图标按钮，消除行内重排抖动，同时保留已备注与历史昵称提示",
      ]),
    }),
    "0.12.1": Object.freeze({
      added: Object.freeze([
        "关系雷达手动更新支持中途取消，关系事件支持搜索改名事件的旧昵称",
        "粉丝体检新增重置筛选，并可从体检卡片和移除记录直接打开主页或友人档案",
      ]),
      improved: Object.freeze([
        "关系事件、粉丝变化、关系概览、友人档案、粉丝体检和移除记录从子页面返回时保留展开条数与滚动位置",
        "自动更新间隔改为选择即保存；私信导出接入深浅色主题与 30 秒请求超时保护",
        "优化多档案与长信息流的本地记录索引性能，补充信息流书签曾用名提示与关闭标签页前的未完成操作保护",
      ]),
      fixed: Object.freeze([
        "修复私信页面启动顺序导致的初始化异常，以及粉丝体检未知移除结果在往返子页面后丢失隔离状态的问题",
      ]),
    }),
    "0.12.0": Object.freeze({
      added: Object.freeze([
        "关系概览新增当前可见关注名单，可按互关或单向关注筛选，按昵称、微博备注或 UID 搜索",
        "微博计步器新增近 7 天、近 30 天汇总和历史每日明细，浏览条数按日累计",
        "粉丝变化支持按昵称或 UID 搜索，并可从事件卡片打开主页或写友人档案",
      ]),
      improved: Object.freeze([
        "从关系概览、关系事件或粉丝变化进入档案与时间线后，可返回原入口并保留筛选条件",
        "调整深浅色主题、字体、控件和卡片样式，以及私信导出控件的宽度约束",
      ]),
      fixed: Object.freeze([
        "切换工具箱面板时也检查档案未保存修改，拒绝离开后保留原草稿与编辑状态",
        "工具箱面板打开时，Esc 不再同时关闭底层的历史昵称浮层或信息流档案卡片",
        "自动更新失败时优先显示具体原因，正确提示请求超时、请求安全上限和浏览器锁不可用",
      ]),
    }),
    "0.11.0": Object.freeze({
      added: Object.freeze([
        "粉丝体检可保存筛选方案、按粉丝数等排序，并可按筛选结果的顺序一次选满 200 个",
        "移除记录：成功移除的粉丝会尽力写入本地记录，可搜索和导出 CSV",
        "手动更新进行中可回到进度页；离开后才完成的更新，结果可在首页查看",
        "关系事件按账号归并显示，并可从事件卡片直接写友人档案",
      ]),
      improved: Object.freeze([
        "已移除的账号不再列出，可以连续处理多批，无需先更新粉丝快照",
        "批量选择默认跳过快照中你也关注或有友人档案的账号，仍可逐个勾选",
        "友人档案有未保存修改时，关闭或返回前先确认；保存进行中不能离开",
        "批量移除中某个账号的操作长时间未完成时，提示退出方式及其后果",
      ]),
    }),
    "0.10.2": Object.freeze({
      improved: Object.freeze([
        "粉丝体检支持跨页手动保留选择，每批最多移除 200 个；修改筛选条件会清空选择",
        "长面板随内容增长，粉丝体检操作栏贴底显示，滚动预留随操作栏高度变化更新",
        "调整事实卡片和事件行，扫描进度改为吃豆人动画，尊重减少动态效果偏好",
      ]),
      fixed: Object.freeze([
        "批量执行期间保护面板和停止入口，拒绝忙碌时的选择变更",
        "选择或账号状态变化时作废旧确认，执行前重新核对名单，避免重试结果待确认的账号",
        "修复窄窗口中的长昵称、错误码、设置页签和历史昵称浮层溢出，以及确认按钮被底栏遮挡的问题",
      ]),
    }),
    "0.10.1": Object.freeze({
      improved: Object.freeze([
        "工具箱首页改为模块布局，统一深浅色主题、控件和状态显示",
        "补齐面板和页签的键盘操作与焦点恢复，输入时延后新功能通知",
        "重写项目介绍，明确功能范围、本地数据与操作边界",
      ]),
      fixed: Object.freeze([
        "修复多标签页关系雷达更新时，较晚返回的旧结果可能覆盖新快照的问题",
        "修复雷达本地数据损坏后无法打开工具箱或用备份恢复的问题",
        "关注和粉丝读取增加请求期限，粉丝取消可中断读取并阻止等待提交的写入",
        "修复扫描结果可能替换当前面板、恢复结果可能覆盖新草稿的问题",
      ]),
    }),
    "0.10.0": Object.freeze({
      added: Object.freeze([
        "新增友人档案：为账号写私人备注、添加标签，并按昵称、UID、备注或标签搜索",
        "新增可选主页和信息流友人档案；点击作者旁的书签即可查看、添加或编辑",
        "备份升级为 Backup v3，包含友人档案；恢复旧 v1/v2 备份不会影响已有档案",
      ]),
      improved: Object.freeze([
        "友人卡片默认先查看，主动编辑后才显示表单；没有实际修改时可直接关闭",
        "信息流入口使用轻量书签，支持无评语纯转发的昵称位置；卡片过高时内部滚动",
      ]),
      fixed: Object.freeze([
        "保护跨标签编辑与同页草稿，避免较新的备注被静默覆盖",
        "信息流节点复用时重新校验作者；原微博消失后有修改的草稿停靠在窗口内",
        "输入法组词期间的回车不会添加标签或触发保存",
      ]),
    }),
    "0.9.5": Object.freeze({
      improved: Object.freeze([
        "改进推广内容过滤在不同信息流结构下的识别与恢复行为",
        "改进自动更新状态记录的一致性，避免不同更新尝试的结果被错误对应",
      ]),
      fixed: Object.freeze([
        "修复部分内嵌推广模块可能导致正常微博整条被隐藏的问题",
        "修复备份恢复与粉丝快照并发更新时可能覆盖较新本地状态或产生错误变化记录的问题",
        "修复部分备份恢复失败情况下状态提示不够准确的问题",
      ]),
    }),
    "0.9.4": Object.freeze({
      improved: Object.freeze([
        "改进信息流页面增强的内部更新机制，减少无意义的重复处理和资源占用",
      ]),
      fixed: Object.freeze([
        "修复推广过滤在部分页面结构下可能反复触发自身更新的问题",
        "修复首页与个人主页快速切换时，信息流页面增强可能未能重新绑定的问题",
        "修复微博信息流容器被重新创建后，页面增强可能继续停留在旧容器的问题",
      ]),
    }),
    "0.9.3": Object.freeze({
      improved: Object.freeze([
        "优化原创长微博自动展开时机：滚动过程中不再展开，并优先在当前阅读位置稳定后处理",
        "隐藏信息流推广内容时改进虚拟列表布局处理，减少被隐藏卡片留下大块空白",
      ]),
      fixed: Object.freeze([
        "修复长微博在已经划过后从页面上方迟到展开，导致当前阅读位置明显位移的问题",
        "修复部分推广卡片隐藏后仍保留原有虚拟列表高度、形成大面积空白的问题",
      ]),
    }),
    "0.9.2": Object.freeze({
      improved: Object.freeze([
        "自动展开调整为“自动展开原创长微博”，并支持首页、“最新微博”和数字 UID 个人主页；转发微博保持折叠",
        "改进信息流推广内容识别，并增强对当前微博卡片结构和虚拟列表复用的适配",
      ]),
      fixed: Object.freeze([
        "修复页面加载时信息流尚未挂载，导致推广过滤或自动展开可能需要切换设置后才会启动的问题",
        "修复正常滚动和虚拟列表复用过程中，新出现的推广卡片或原创长微博可能漏处理的问题",
      ]),
    }),
    "0.9.1": Object.freeze({
      added: Object.freeze([
        "新增可选“强力规则”，可进一步尝试隐藏推荐、广告等推广标签和明确广告模块",
        "新增“自动展开长微博”，可在首页和“最新微博”中自动展开进入视野的外层长微博",
      ]),
      improved: Object.freeze([
        "“页面设置”整理为“浏览体验”，并分为“信息流 / 增强 / 净化”三个页签",
        "整理页面功能与启动任务的生命周期边界，减少互相干扰",
      ]),
    }),
    "0.9.0": Object.freeze({
      improved: Object.freeze([
        "项目源码拆分为可维护的有序源码片段，发布脚本仍保持单文件",
        "新增可复现构建与源码/发布文件一致性校验",
      ]),
    }),
    "0.8.3": Object.freeze({
      improved: Object.freeze([
        "“隐藏荐读”现在同时支持首页和“最新微博”",
      ]),
      fixed: Object.freeze([
        "修复首页中明确标记为“荐读”的内容不会被该设置隐藏的问题",
      ]),
    }),
    "0.8.2": Object.freeze({
      improved: Object.freeze([
        "项目说明改为中文主导，安装、隐私与功能边界更清晰",
        "新增公开核心回归测试，便于验证关键数据语义与导出安全",
      ]),
    }),
    "0.8.1": Object.freeze({
      added: Object.freeze([
        "最新微博可隐藏明确标记为“荐读”的内容",
        "个人主页可显示 Toolkit 本地小档案",
        "新增“微博计步器”，可在本地查看网页版活跃时间和浏览数量",
      ]),
      improved: Object.freeze(["新增版本更新提示，可查看历史更新记录"]),
    }),
    "0.8.0": Object.freeze({
      added: Object.freeze([
        "新增默认关闭的“页面设置”",
        "每个标签页可优先一次进入按时间排序的“最新微博”",
        "可独立隐藏微博热搜、整个右侧栏、顶部推荐或顶部视频入口",
      ]),
    }),
    "0.7.1": Object.freeze({
      improved: Object.freeze([
        "自动更新设置可显示最近一次自动尝试的成功、失败或安全跳过结果",
        "粉丝体检筛选布局更清晰，并支持公开微博数上限",
      ]),
      fixed: Object.freeze([
        "粉丝快照自动更新不再依据不可靠的接口总数提前放弃扫描",
      ]),
    }),
    "0.7.0": Object.freeze({
      added: Object.freeze([
        "新增粉丝快照与中性的粉丝变化记录",
        "新增本地粉丝体检筛选",
        "支持逐个或最多 50 个一批、逐项确认并顺序执行的移除粉丝操作",
        "备份升级为 v2，可包含粉丝快照和粉丝变化记录",
        "私信 Markdown 导出可在支持的浏览器中先选择保存位置",
      ]),
    }),
    "0.6.0": Object.freeze({
      added: Object.freeze([
        "可将当前普通一对一私信会话导出为紧凑的 Markdown 对话记录",
        "支持顺序读取较长历史、进度显示、取消和分页完整性校验",
      ]),
    }),
    "0.5.2": Object.freeze({
      improved: Object.freeze([
        "Toolkit 外观可选择跟随系统、浅色或深色",
        "改善浅色模式下的启动器可读性，并集中显示自动更新与外观设置",
      ]),
    }),
    "0.5.1": Object.freeze({
      added: Object.freeze([
        "启动器新增未读事件提示，并可查看关系概览",
        "关系事件可导出为 CSV 或 Markdown",
      ]),
      improved: Object.freeze([
        "用户脚本菜单简化为一个“打开工具箱”入口",
        "Toolkit 自有界面支持跟随系统深色外观",
      ]),
    }),
    "0.5.0": Object.freeze({
      added: Object.freeze([
        "新增备份恢复：验证账号和文件后预览并完整替换本地关系雷达状态",
        "新增默认关闭的页面打开时自动更新，可选择多个固定间隔",
      ]),
    }),
    "0.4.0": Object.freeze({
      added: Object.freeze([
        "立即更新时显示当前页、请求数和已验证记录数",
        "新增事件详情和按 UID 归并的个人关系时间线",
        "事件列表可按昵称或 UID 搜索",
      ]),
    }),
    "0.3.2": Object.freeze({
      improved: Object.freeze([
        "单次关系雷达扫描请求上限从 30 提高到 100",
        "达到请求上限时显示已请求、已读取和接口报告总数",
      ]),
    }),
    "0.3.1": Object.freeze({
      improved: Object.freeze(["在用户脚本元数据中明确标注 MPL-2.0 许可"]),
    }),
    "0.3.0": Object.freeze({
      added: Object.freeze([
        "关系雷达可按稳定 UID 保存可见关注快照并比较后续变化",
        "记录新增、消失、关注你的状态变化和昵称变化",
        "提供独立的 Weibo Toolkit 启动器和用户脚本菜单入口",
        "可手动导出当前账号的本地 JSON 备份",
      ]),
    }),
  });
  const THEME_VALUES = Object.freeze(["system", "light", "dark"]);
  const THEME_CHOICES = Object.freeze([
    ["system", "跟随系统"],
    ["light", "浅色"],
    ["dark", "深色"],
  ]);

  const EVENT = Object.freeze({
    VISIBLE_FOLLOWING_ADDED: "VISIBLE_FOLLOWING_ADDED",
    VISIBLE_FOLLOWING_DISAPPEARED: "VISIBLE_FOLLOWING_DISAPPEARED",
    FOLLOW_ME_GAINED: "FOLLOW_ME_GAINED",
    FOLLOW_ME_LOST: "FOLLOW_ME_LOST",
    SCREEN_NAME_CHANGED: "SCREEN_NAME_CHANGED",
  });

  const EVENT_LABELS = Object.freeze({
    [EVENT.VISIBLE_FOLLOWING_ADDED]: "出现在你的可见关注列表",
    [EVENT.VISIBLE_FOLLOWING_DISAPPEARED]: "从你的可见关注列表消失",
    [EVENT.FOLLOW_ME_GAINED]: "开始关注你",
    [EVENT.FOLLOW_ME_LOST]: "停止关注你",
    [EVENT.SCREEN_NAME_CHANGED]: "昵称已更改",
  });

  const FAILURE_LABELS = Object.freeze({
    UID_UNAVAILABLE: "无法可靠识别当前登录账号。",
    ACCOUNT_CHANGED_DURING_SCAN: "当前登录账号与本页不一致或已变化，请刷新微博后重试。",
    SESSION_UNVERIFIED: "无法核实当前登录账号，请刷新微博并确认登录后重试。",
    STALE_SCAN: "扫描结果早于当前已保存快照。",
    RADAR_SCAN_CANCELLED: "读取已取消。",
    LOGIN_REQUIRED: "登录已失效，请重新登录。",
    HTTP_ERROR: "接口返回 HTTP 错误。",
    CHALLENGE_OR_UNEXPECTED_RESPONSE: "收到验证页面或意外 HTML。",
    NON_JSON_RESPONSE: "接口未返回有效 JSON。",
    UNEXPECTED_CONTENT_TYPE: "接口响应类型异常。",
    UNEXPECTED_SCHEMA: "接口数据结构异常。",
    PAGINATION_FAILURE: "分页链不可信。",
    NETWORK_ERROR: "网络请求失败。",
    PERSISTENCE_ERROR: "本地保存失败。",
    CONCURRENT_MODIFICATION:
      "检测到另一个微博标签页正在修改关系雷达数据，本次操作未保存。请在其中一个标签页重新操作。",
    STORAGE_ERROR: "本地状态无法读取。",
    BACKUP_EXPORT_ERROR: "备份导出失败。",
    BACKUP_RESTORE_ERROR: "备份恢复失败。",
    EVENT_EXPORT_ERROR: "事件导出失败。",
    UPDATE_ALREADY_RUNNING: "另一个关系扫描正在进行。",
    STATE_LOCK_UNAVAILABLE:
      "暂时无法安全地保存本地数据，本次操作未保存。请稍后重试。",
    UNKNOWN_FAILURE: "未知失败。",
  });

  const hasOwn = (value, key) =>
    Object.prototype.hasOwnProperty.call(value, key);

  let updateRunning = false;
  let automaticUpdateOwnerUid = null;
  let followerUpdateRunning = false;
  let privateMessageExportInFlight = false;
  let beforeUnloadGuardInstalled = false;
  // A manual scan in this tab, so its progress panel can be reopened after it
  // was closed, and the outcome of one that finished while the user was
  // elsewhere. Both live only as long as the page: they are a convenience for
  // this visit, not a record.
  let manualRadarRun = null;
  let manualFollowerRun = null;
  let manualAllRun = null;
  let unseenManualRadarResult = null;
  let unseenManualFollowerResult = null;
  let unseenManualAllResult = null;
  const lastManualUpdateByOwner = new Map();
  let followerRemovalInFlight = false;
  let backupRestoreSelecting = false;
  let backupRestoreRunning = false;
  let usagePreviewOwnerUid = null;
  let usageGeneration = 0;

  function anyRelationshipTaskBusy() {
    return (
      updateRunning ||
      followerUpdateRunning ||
      followerRemovalInFlight ||
      backupRestoreRunning ||
      manualAllRun !== null
    );
  }
  let panelRoot = null;
  let panelCache = null;
  let panelSizeFixed = false;
  let panelReturnFocus = null;
  let panelHeaderButtons = [];
  let panelExitLocked = false;
  let launcherButton = null;
  let launcherLabel = null;
  let launcherBadge = null;
  let launcherStatusTimer = null;
  let launcherStatusOwnerUid = null;
  let currentTheme = DEFAULT_THEME;
  let pageCleanupPreferences = null;
  let pagePreferenceStyleNode = null;
  let preferLatestFeed = false;
  let pageRouteHookInstalled = false;
  let pageRouteSyncScheduled = false;
  let latestFeedNavigationPending = false;
  let latestRecommendedObserver = null;
  let latestRecommendedRoot = null;
  let latestRecommendedDiscoveryObserver = null;
  let latestRecommendedDiscoveryHost = null;
  let longPostIntersectionObserver = null;
  let longPostObservedControls = new Set();
  let longPostClickedControlStates = new WeakMap();
  let profileExtrasObserver = null;
  let profileExtrasDiscoveryTimer = null;
  let profileExtrasDiscoveryCount = 0;
  let profileExtrasEnsureScheduled = false;
  let activeProfileContext = null;
  let activeProfileNicknamePopover = null;
  let usageEnabledPreference = false;
  let usageCornerPreference = false;
  let usageRuntimeOwnerUid = null;
  let usageState = null;
  let usageSessionOwnerUid = null;
  let usageSessionActiveSeconds = 0;
  let usageSessionPostIds = new Set();
  let usagePending = { activeSeconds: 0, postIds: new Set() };
  let usageLastActivityMonotonic = Number.NEGATIVE_INFINITY;
  let usageLastHeartbeatMonotonic = null;
  let usageHeartbeatTimer = null;
  let usageFlushTimer = null;
  let usageFlushInFlight = null;
  let usageListenersInstalled = false;
  let usageFeedRoot = null;
  let usageFeedObserver = null;
  let usageFeedMutationsScheduled = false;
  let usagePendingMutations = [];
  let usageIntersectionObserver = null;
  let usageFeedDiscoveryTimer = null;
  let usageFeedDiscoveryCount = 0;
  let usageCardStates = new Map();
  let usageCornerButton = null;
  let panelDismissHandler = null;

  function normalizeStableUid(value) {
    if (typeof value === "number") {
      return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
    }
    if (typeof value === "string") {
      const candidate = value.trim();
      return /^[1-9]\d*$/.test(candidate) ? candidate : null;
    }
    return null;
  }

  function normalizeNonNegativeInteger(value) {
    if (typeof value === "number") {
      return Number.isSafeInteger(value) && value >= 0 ? value : null;
    }
    if (typeof value === "string" && /^\d+$/.test(value.trim())) {
      const parsed = Number(value.trim());
      return Number.isSafeInteger(parsed) ? parsed : null;
    }
    return null;
  }

  function determineCurrentUid() {
    try {
      if (typeof unsafeWindow !== "undefined" && unsafeWindow.$CONFIG) {
        const uid = normalizeStableUid(unsafeWindow.$CONFIG.uid);
        if (uid !== null) {
          return { ok: true, uid, method: "unsafeWindow.$CONFIG.uid" };
        }
      }
    } catch (_) {
      // A blocked or missing page global is not evidence of an authenticated UID.
    }
    return { ok: false, failureKind: "UID_UNAVAILABLE" };
  }

  function delay(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function cancellableDelay(milliseconds, cancelSignal) {
    if (!cancelSignal) return delay(milliseconds);
    if (cancelSignal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        cancelSignal.removeEventListener("abort", onAbort);
        resolve();
      };
      const timer = setTimeout(() => {
        cancelSignal.removeEventListener("abort", onAbort);
        resolve();
      }, milliseconds);
      cancelSignal.addEventListener("abort", onAbort);
    });
  }

  function clearNode(node) {
    if (!node) return;
    while (node.childNodes.length > 0) node.removeChild(node.childNodes[0]);
  }

  function handleBeforeUnload(event) {
    if (!shouldProtectPageUnload()) return;
    event.preventDefault();
    event.returnValue = "";
  }

  function shouldProtectPageUnload() {
    return Boolean(
      privateMessageExportInFlight ||
        backupRestoreRunning ||
        followerRemovalInFlight ||
        anyFriendNoteEditorHasUnsavedChanges()
    );
  }

  function syncBeforeUnloadGuard() {
    if (
      typeof window === "undefined" ||
      !window ||
      typeof window.addEventListener !== "function" ||
      typeof window.removeEventListener !== "function"
    ) {
      return;
    }
    const needed = shouldProtectPageUnload();
    if (needed && !beforeUnloadGuardInstalled) {
      window.addEventListener("beforeunload", handleBeforeUnload);
      beforeUnloadGuardInstalled = true;
    } else if (!needed && beforeUnloadGuardInstalled) {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      beforeUnloadGuardInstalled = false;
    }
  }

  const SCAN_REQUEST_TIMEOUT_MS = 30000;
  const SESSION_HOME_URL = WEIBO_MAIN_ORIGIN + "/";

  // One read request for a scan, with a deadline that also covers reading the
  // body. A request that never settles would otherwise keep the running flag
  // set for the life of the page. cancelSignal, when given, ends the wait too;
  // the caller decides whether an aborted request was a cancellation.
  async function fetchScanPage(href, cancelSignal) {
    const home = href === SESSION_HOME_URL;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, SCAN_REQUEST_TIMEOUT_MS);
    const forwardCancel = () => controller.abort();
    if (cancelSignal) {
      if (cancelSignal.aborted) controller.abort();
      else cancelSignal.addEventListener("abort", forwardCancel);
    }
    const networkFailure = (error, httpStatus) => {
      const failure = {
        ok: false,
        failureKind: "NETWORK_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
      if (typeof httpStatus === "number") failure.httpStatus = httpStatus;
      if (timedOut) failure.reason = "REQUEST_TIMEOUT";
      return failure;
    };
    try {
      let response;
      try {
        response = await fetch(href, {
          method: "GET",
          credentials: "same-origin",
          headers: { Accept: home ? "text/html" : "application/json" },
          cache: "no-store",
          redirect: home ? "manual" : "follow",
          signal: controller.signal,
        });
      } catch (error) {
        return networkFailure(error);
      }
      try {
        return { ok: true, response, body: await response.text() };
      } catch (error) {
        return networkFailure(error, response.status);
      }
    } finally {
      clearTimeout(timer);
      if (cancelSignal) cancelSignal.removeEventListener("abort", forwardCancel);
    }
  }

  // A loaded tab can keep A's $CONFIG after another tab signs in as B.
  // Only read the desktop home page's guarded JSON assignment. Do not run
  // scripts, load subresources or infer the viewer from a profile or list.
  function sessionUidFromHome(html) {
    let uid = null;
    for (const [, script] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
      const config = /\btry\s*\{\s*window\.\$CONFIG\s*=\s*(\{[\s\S]*?\})\s*;\s*\}\s*catch\s*\(/g;
      for (const [, literal] of script.matchAll(config)) {
        if (uid !== null) return null;
        let data;
        try {
          data = JSON.parse(literal);
        } catch (_) {
          return null;
        }
        if (!isPlainObject(data.user)) return null;
        uid = normalizeStableUid(data.user.id);
        if (uid === null ||
            (hasOwn(data.user, "idstr") && normalizeStableUid(data.user.idstr) !== uid) ||
            (hasOwn(data, "uid") && normalizeStableUid(data.uid) !== uid)) return null;
      }
    }
    return uid;
  }

  async function verifySessionOwner(ownerUid, cancelSignal) {
    const changed = { ok: false, failureKind: "ACCOUNT_CHANGED_DURING_SCAN" };
    const unverified = { ok: false, failureKind: "SESSION_UNVERIFIED" };
    if (location.origin !== WEIBO_MAIN_ORIGIN) return unverified;
    if (!isCurrentOwner(ownerUid)) return changed;
    const fetched = await fetchScanPage(SESSION_HOME_URL, cancelSignal);
    if (!fetched.ok) return fetched;
    const { response, body } = fetched;
    if (!response.ok || response.status !== 200 || response.redirected || response.url !== SESSION_HOME_URL ||
        !/^text\/html(?:\s*;|$)/i.test(response.headers.get("content-type") || "")) return unverified;
    const uid = sessionUidFromHome(body);
    if (uid === null) return unverified;
    return uid === ownerUid && isCurrentOwner(ownerUid) ? { ok: true } : changed;
  }

  // No session result is reused across scans or the two stages of "update
  // all". Keep network reads outside the short snapshot write locks.
  async function scanWithVerifiedSession(ownerUid, cancelKind, scan, {
    isCancelled, cancelSignal: signal, beforeFirstRequest,
  }) {
    const cancelled = () => signal?.aborted || isCancelled?.();
    const stopped = { ok: false, failureKind: cancelKind, requestsMade: 0 };
    if (cancelled()) return stopped;
    const before = await verifySessionOwner(ownerUid, signal);
    if (cancelled()) return stopped;
    if (!before.ok) return { ...before, requestsMade: 0 };
    // A stale tab must not start the real owner's automatic scan cooldown.
    if (beforeFirstRequest) {
      const permission = beforeFirstRequest();
      if (!permission.ok) return { ...permission, requestsMade: 0, failedPage: 1 };
    }
    const result = await scan();
    if (!result.ok) return result;
    const { requestsMade } = result;
    if (cancelled()) return { ...stopped, requestsMade };
    const after = await verifySessionOwner(ownerUid, signal);
    if (cancelled()) return { ...stopped, requestsMade };
    return after.ok ? result : { ...after, requestsMade };
  }

  function buildRequestUrl(ownerUid, page) {
    const url = new URL(ENDPOINT, location.origin);
    url.searchParams.set("uid", ownerUid);
    url.searchParams.set("page", String(page));
    return url;
  }

  function looksLikeLoginUrl(url) {
    try {
      const parsed = new URL(url);
      return (
        parsed.hostname === "passport.weibo.com" ||
        /(^|\/)login(?:\/|$)/i.test(parsed.pathname)
      );
    } catch (_) {
      return false;
    }
  }

  function looksLikeHtml(contentType, body) {
    return (
      /text\/html|application\/xhtml\+xml/i.test(contentType) ||
      /^\s*(?:<!doctype\s+html|<html\b)/i.test(body)
    );
  }

  async function requestFollowingPage(ownerUid, page, cancelSignal) {
    const url = buildRequestUrl(ownerUid, page);
    const fetched = await fetchScanPage(url.href, cancelSignal);
    if (!fetched.ok) return fetched;
    const { response, body } = fetched;
    const contentType = response.headers.get("content-type") || "unavailable";

    let data = null;
    let validJson = false;
    try {
      data = JSON.parse(body);
      validJson = true;
    } catch (_) {
      // Classified below without treating malformed input as an empty result.
    }

    if (looksLikeLoginUrl(response.url) || response.status === 401) {
      return { ok: false, failureKind: "LOGIN_REQUIRED", httpStatus: response.status };
    }
    if (!response.ok) {
      return { ok: false, failureKind: "HTTP_ERROR", httpStatus: response.status };
    }
    if (looksLikeHtml(contentType, body)) {
      return {
        ok: false,
        failureKind: "CHALLENGE_OR_UNEXPECTED_RESPONSE",
        httpStatus: response.status,
      };
    }
    if (!validJson) {
      return { ok: false, failureKind: "NON_JSON_RESPONSE", httpStatus: response.status };
    }
    if (!/(?:application|text)\/[^;]*json/i.test(contentType)) {
      return {
        ok: false,
        failureKind: "UNEXPECTED_CONTENT_TYPE",
        httpStatus: response.status,
      };
    }
    return { ok: true, data };
  }

  function validateAndConvertUser(user) {
    if (!user || typeof user !== "object" || Array.isArray(user)) {
      return { ok: false, reason: "USER_RECORD_NOT_OBJECT" };
    }

    const requiredFields = [
      "id",
      "idstr",
      "screen_name",
      "following",
      "follow_me",
      "remark",
    ];
    for (const field of requiredFields) {
      if (!hasOwn(user, field)) {
        return { ok: false, reason: `MISSING_USER_FIELD:${field}` };
      }
    }

    const id = normalizeStableUid(user.id);
    const idstr = normalizeStableUid(user.idstr);
    if (id === null || idstr === null || id !== idstr) {
      return { ok: false, reason: "UNUSABLE_OR_CONFLICTING_STABLE_UID" };
    }
    if (typeof user.screen_name !== "string") {
      return { ok: false, reason: "INVALID_SCREEN_NAME" };
    }
    if (typeof user.following !== "boolean") {
      return { ok: false, reason: "INVALID_FOLLOWING_VALUE" };
    }
    if (typeof user.follow_me !== "boolean") {
      return { ok: false, reason: "INVALID_FOLLOW_ME_VALUE" };
    }
    if (typeof user.remark !== "string" && user.remark !== null) {
      return { ok: false, reason: "INVALID_REMARK_VALUE" };
    }

    return {
      ok: true,
      record: {
        uid: idstr,
        screenName: user.screen_name,
        following: user.following,
        followsMe: user.follow_me,
        remark: user.remark,
      },
    };
  }

  function validatePageData(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { ok: false, reason: "TOP_LEVEL_NOT_OBJECT" };
    }
    if (hasOwn(data, "ok") && ![1, "1", true].includes(data.ok)) {
      return { ok: false, reason: "API_OK_INDICATOR_NOT_SUCCESS" };
    }
    if (!Array.isArray(data.users)) {
      return { ok: false, reason: "USERS_ARRAY_MISSING_OR_INVALID" };
    }
    if (!hasOwn(data, "total_number")) {
      return { ok: false, reason: "TOTAL_NUMBER_MISSING" };
    }
    if (!hasOwn(data, "previous_cursor") || !hasOwn(data, "next_cursor")) {
      return { ok: false, reason: "CURSOR_FIELD_MISSING" };
    }
    return { ok: true };
  }

  function reportScanProgress(onProgress, progress) {
    if (typeof onProgress !== "function") return;
    try {
      onProgress(progress);
    } catch (_) {
      // Progress presentation is advisory only and must never affect the scan.
    }
  }

  async function scanFollowing(ownerUid, onProgress, isCancelled, options) {
    const recordsByUid = new Map();
    const seenNextCursors = new Set();
    const seenPaginationStates = new Set();
    let initialReportedTotal = null;
    let reportedTotal = null;
    let maxReportedTotal = 0;
    let reportedTotalChanged = false;
    let previousPageNextCursor = null;
    let requestsMade = 0;

    for (let page = 1; page <= MAX_REQUESTS; page += 1) {
      if (typeof isCancelled === "function" && isCancelled()) {
        return { ok: false, failureKind: "RADAR_SCAN_CANCELLED", requestsMade };
      }
      if (requestsMade > 0) {
        await cancellableDelay(REQUEST_DELAY_MS, options.cancelSignal);
      }
      if (typeof isCancelled === "function" && isCancelled()) {
        return { ok: false, failureKind: "RADAR_SCAN_CANCELLED", requestsMade };
      }
      const ownerBeforeRequest = determineCurrentUid();
      if (!ownerBeforeRequest.ok || ownerBeforeRequest.uid !== ownerUid) {
        return {
          ok: false,
          failureKind: "ACCOUNT_CHANGED_DURING_SCAN",
          requestsMade,
          failedPage: page,
        };
      }
      requestsMade += 1;

      const response = await requestFollowingPage(
        ownerUid,
        page,
        options.cancelSignal
      );
      if (typeof isCancelled === "function" && isCancelled()) {
        return { ok: false, failureKind: "RADAR_SCAN_CANCELLED", requestsMade };
      }
      if (!response.ok) {
        return { ...response, requestsMade, failedPage: page };
      }

      const validation = validatePageData(response.data);
      if (!validation.ok) {
        return {
          ok: false,
          failureKind: "UNEXPECTED_SCHEMA",
          reason: validation.reason,
          requestsMade,
          failedPage: page,
        };
      }

      const pageTotal = normalizeNonNegativeInteger(response.data.total_number);
      const previousCursor = normalizeNonNegativeInteger(
        response.data.previous_cursor
      );
      const nextCursor = normalizeNonNegativeInteger(response.data.next_cursor);
      if (pageTotal === null) {
        return {
          ok: false,
          failureKind: "UNEXPECTED_SCHEMA",
          reason: "INVALID_TOTAL_NUMBER",
          requestsMade,
          failedPage: page,
        };
      }
      if (previousCursor === null || nextCursor === null) {
        return {
          ok: false,
          failureKind: "PAGINATION_FAILURE",
          reason: "INVALID_CURSOR_VALUE",
          requestsMade,
          failedPage: page,
        };
      }
      if (initialReportedTotal === null) initialReportedTotal = pageTotal;
      else if (pageTotal !== reportedTotal) reportedTotalChanged = true;
      reportedTotal = pageTotal;
      if (pageTotal > maxReportedTotal) maxReportedTotal = pageTotal;
      if (
        (page === 1 && previousCursor !== 0) ||
        (page > 1 && previousCursor !== previousPageNextCursor)
      ) {
        return {
          ok: false,
          failureKind: "PAGINATION_FAILURE",
          reason: "PREVIOUS_CURSOR_CHAIN_BROKEN",
          requestsMade,
          failedPage: page,
        };
      }

      const paginationState = `${page}:${previousCursor}:${nextCursor}`;
      if (seenPaginationStates.has(paginationState)) {
        return {
          ok: false,
          failureKind: "PAGINATION_FAILURE",
          reason: "REPEATED_PAGINATION_STATE",
          requestsMade,
          failedPage: page,
        };
      }
      seenPaginationStates.add(paginationState);

      for (let index = 0; index < response.data.users.length; index += 1) {
        const converted = validateAndConvertUser(response.data.users[index]);
        if (!converted.ok) {
          return {
            ok: false,
            failureKind: "UNEXPECTED_SCHEMA",
            reason: converted.reason,
            requestsMade,
            failedPage: page,
            failedRecordIndex: index,
          };
        }
        if (recordsByUid.has(converted.record.uid)) {
          return {
            ok: false,
            failureKind: "PAGINATION_FAILURE",
            reason: "DUPLICATE_STABLE_UID",
            requestsMade,
            failedPage: page,
          };
        }
        recordsByUid.set(converted.record.uid, converted.record);
      }

      reportScanProgress(onProgress, {
        page,
        requestsMade,
        visibleRecordsCollected: recordsByUid.size,
        reportedTotal,
      });

      if (nextCursor === 0) {
        if (recordsByUid.size > reportedTotal) {
          if (reportedTotalChanged && recordsByUid.size <= maxReportedTotal) {
            reportedTotal = recordsByUid.size;
          } else {
            return {
              ok: false,
              failureKind: "PAGINATION_FAILURE",
              reason: "VISIBLE_COUNT_EXCEEDS_REPORTED_TOTAL",
              requestsMade,
              failedPage: page,
            };
          }
        }
        const records = [...recordsByUid.values()].sort((a, b) =>
          a.uid.localeCompare(b.uid)
        );
        return {
          ok: true,
          requestsMade,
          reportedTotalChanged,
          snapshot: {
            capturedAt: new Date().toISOString(),
            reportedTotal,
            visibleCount: records.length,
            unresolvedRelationCount: reportedTotal - records.length,
            records,
          },
        };
      }

      const cursorKey = String(nextCursor);
      if (seenNextCursors.has(cursorKey)) {
        return {
          ok: false,
          failureKind: "PAGINATION_FAILURE",
          reason: "REPEATED_NEXT_CURSOR",
          requestsMade,
          failedPage: page,
        };
      }
      seenNextCursors.add(cursorKey);
      previousPageNextCursor = nextCursor;
    }

    return {
      ok: false,
      failureKind: "PAGINATION_FAILURE",
      reason: "HARD_REQUEST_CEILING_REACHED",
      requestsMade,
      visibleRecordsCollected: recordsByUid.size,
      reportedTotal,
    };
  }

  function storageKey(ownerUid) {
    return `${STORAGE_PREFIX}${ownerUid}`;
  }

  function emptyState(ownerUid) {
    return {
      schemaVersion: SCHEMA_VERSION,
      ownerUid,
      latestSnapshot: null,
      events: [],
    };
  }

  function isPlainObject(value) {
    return Boolean(value && typeof value === "object" && !Array.isArray(value));
  }

  function isValidStoredRecord(record) {
    return Boolean(
      isPlainObject(record) &&
        typeof record.uid === "string" &&
        normalizeStableUid(record.uid) === record.uid &&
        typeof record.screenName === "string" &&
        typeof record.following === "boolean" &&
        typeof record.followsMe === "boolean" &&
        (typeof record.remark === "string" || record.remark === null)
    );
  }

  function isValidStoredSnapshot(snapshot) {
    if (
      !isPlainObject(snapshot) ||
      typeof snapshot.capturedAt !== "string" ||
      !Number.isFinite(Date.parse(snapshot.capturedAt)) ||
      !Number.isSafeInteger(snapshot.reportedTotal) ||
      snapshot.reportedTotal < 0 ||
      !Number.isSafeInteger(snapshot.visibleCount) ||
      snapshot.visibleCount < 0 ||
      !Number.isSafeInteger(snapshot.unresolvedRelationCount) ||
      snapshot.unresolvedRelationCount < 0 ||
      !Array.isArray(snapshot.records) ||
      snapshot.visibleCount !== snapshot.records.length ||
      snapshot.reportedTotal - snapshot.visibleCount !==
        snapshot.unresolvedRelationCount
    ) {
      return false;
    }

    const seenUids = new Set();
    for (const record of snapshot.records) {
      if (!isValidStoredRecord(record) || seenUids.has(record.uid)) return false;
      seenUids.add(record.uid);
    }
    return true;
  }

  function isValidStoredEvent(event) {
    if (
      !isPlainObject(event) ||
      typeof event.id !== "string" ||
      event.id.length === 0 ||
      !Object.values(EVENT).includes(event.type) ||
      typeof event.detectedAt !== "string" ||
      !Number.isFinite(Date.parse(event.detectedAt)) ||
      typeof event.subjectUid !== "string" ||
      normalizeStableUid(event.subjectUid) !== event.subjectUid ||
      typeof event.displayName !== "string" ||
      typeof event.read !== "boolean" ||
      !isPlainObject(event.previous) ||
      !isPlainObject(event.current)
    ) {
      return false;
    }

    if (event.type === EVENT.VISIBLE_FOLLOWING_ADDED) {
      return event.previous.visible === false && event.current.visible === true;
    }
    if (event.type === EVENT.VISIBLE_FOLLOWING_DISAPPEARED) {
      return event.previous.visible === true && event.current.visible === false;
    }
    if (event.type === EVENT.FOLLOW_ME_GAINED) {
      return event.previous.followsMe === false && event.current.followsMe === true;
    }
    if (event.type === EVENT.FOLLOW_ME_LOST) {
      return event.previous.followsMe === true && event.current.followsMe === false;
    }
    return (
      typeof event.previous.screenName === "string" &&
      typeof event.current.screenName === "string"
    );
  }

  // Marking and clearing both target IDs. A repeated ID would affect more
  // than the event the user chose, even if both records are valid in isolation.
  function storedEventsError(events, validEvent, invalidReason) {
    if (!Array.isArray(events)) return invalidReason;
    const ids = new Set();
    for (const event of events) {
      if (!validEvent(event)) return invalidReason;
      if (ids.has(event.id)) return "DUPLICATE_EVENT_ID";
      ids.add(event.id);
    }
    return null;
  }

  function radarStateError(state, ownerUid) {
    if (
      !isPlainObject(state) ||
      state.schemaVersion !== SCHEMA_VERSION ||
      state.ownerUid !== ownerUid ||
      (state.latestSnapshot !== null && !isValidStoredSnapshot(state.latestSnapshot))
    ) {
      return "INVALID_STATE";
    }
    return storedEventsError(state.events, isValidStoredEvent, "INVALID_STATE");
  }

  function invalidatePanelState(domain) {
    if (!panelCache) return;
    panelCache[domain] = null;
    if (domain !== "notes") {
      panelCache.facts = null;
      panelCache.rows = null;
    }
  }

  // Keep at most one validated string per domain during a panel visit.
  // Every caller still reads GM storage, including inside write locks. The
  // parsed states are read-only, and all edits construct replacement states.
  function readPanelState(domain, ownerUid, raw, parse) {
    const saved = panelCache?.[domain];
    if (saved && saved.state.ownerUid === ownerUid && saved.raw === raw) return saved;
    invalidatePanelState(domain);
    const loaded = parse(raw, ownerUid);
    if (panelCache && loaded.ok) panelCache[domain] = loaded;
    return loaded;
  }

  function radarStateFromRaw(raw, ownerUid) {
    if (raw === null) return { ok: true, state: emptyState(ownerUid), raw: null };
    if (typeof raw !== "string") {
      return { ok: false, failureKind: "STORAGE_ERROR", reason: "STATE_NOT_STRING" };
    }
    const state = JSON.parse(raw);
    const error = radarStateError(state, ownerUid);
    if (error) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: error === "INVALID_STATE" ? "STATE_SCHEMA_INVALID" : error,
      };
    }
    return { ok: true, state, raw };
  }

  function loadState(ownerUid) {
    try {
      const raw = GM_getValue(storageKey(ownerUid), null);
      return readPanelState("radar", ownerUid, raw ?? null, radarStateFromRaw);
    } catch (error) {
      invalidatePanelState("radar");
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
      };
    }
  }

  // Cross-tab serialization for the Friend Radar durable state, mirroring the
  // follower one. GM storage has no atomic compare-and-swap, so the check inside
  // persistState below is an integrity check only: this lock is what actually
  // serializes tabs. It is owner-scoped and held only for local storage work —
  // never across a scan, a delay, or a UI wait.
  const FRIEND_RADAR_STATE_LOCK_PREFIX = "weibo-toolkit-friend-radar-state-";

  function stateLockUnavailable(reason, error) {
    const result = {
      ok: false,
      failureKind: "STATE_LOCK_UNAVAILABLE",
      reason,
    };
    if (error) result.errorName = error.name ? String(error.name) : "Error";
    return result;
  }

  async function withExclusiveStateLock(lockName, transaction) {
    const lockManager = pageLockManager();
    if (lockManager === null) {
      return stateLockUnavailable("LOCK_UNAVAILABLE");
    }
    try {
      return await lockManager.request.call(
        lockManager,
        lockName,
        { mode: "exclusive" },
        async (lock) => {
          if (lock === null) {
            return stateLockUnavailable("LOCK_NOT_ACQUIRED");
          }
          return await transaction();
        }
      );
    } catch (error) {
      return stateLockUnavailable("LOCK_REQUEST_FAILED", error);
    }
  }

  // Keep the existing automatic-update lock name so open tabs share it.
  // Unlike short storage transactions, a scan can span many requests. Do
  // not queue another scan or a restore behind a busy account.
  function relationshipTaskLockName(ownerUid) {
    return "weibo-toolkit-friend-radar-auto-" + ownerUid;
  }

  async function withRelationshipTaskLock(ownerUid, operation) {
    if (!ownerUid) return { ok: false, failureKind: "UID_UNAVAILABLE" };
    const locks = pageLockManager();
    if (!locks) return stateLockUnavailable("LOCK_UNAVAILABLE");
    try {
      return await locks.request(relationshipTaskLockName(ownerUid),
        { mode: "exclusive", ifAvailable: true }, (lock) => {
          if (!lock) return { ok: false, failureKind: "UPDATE_ALREADY_RUNNING" };
          if (!isCurrentOwner(ownerUid)) {
            return { ok: false, failureKind: "ACCOUNT_CHANGED_DURING_SCAN", reason: "OWNER_UID_MISMATCH" };
          }
          return operation();
        }
      );
    } catch (error) {
      return stateLockUnavailable("LOCK_REQUEST_FAILED", error);
    }
  }

  async function withFriendRadarStateLock(ownerUid, transaction) {
    return await withExclusiveStateLock(
      FRIEND_RADAR_STATE_LOCK_PREFIX + ownerUid,
      transaction
    );
  }

  // Callers hold the corresponding state lock. A manager can silently
  // discard writes, so compare the readback with both the old and new value.
  function persistRelationshipState(key, state, expectedRaw) {
    try {
      const serialized = JSON.stringify(state);
      if (GM_getValue(key, null) !== expectedRaw) {
        return { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
      }
      GM_setValue(key, serialized);
      const verified = GM_getValue(key, null);
      if (verified === serialized) return { ok: true };
      return verified === expectedRaw
        ? { ok: false, failureKind: "PERSISTENCE_ERROR", unchanged: true }
        : { ok: false, failureKind: "CONCURRENT_MODIFICATION" };
    } catch (error) {
      return {
        ok: false,
        failureKind: "PERSISTENCE_ERROR",
        errorName: error && error.name ? String(error.name) : "Error",
        rollbackSucceeded: false,
      };
    }
  }

  function persistState(ownerUid, state, expectedRaw) {
    return persistRelationshipState(storageKey(ownerUid), state, expectedRaw);
  }

  function snapshotMap(snapshot) {
    return new Map(snapshot.records.map((record) => [record.uid, record]));
  }

  function makeEvent(type, detectedAt, subjectUid, displayName, previous, current, index) {
    return {
      id: `${detectedAt}:${index + 1}:${type}:${subjectUid}`,
      type,
      detectedAt,
      subjectUid,
      displayName,
      read: false,
      previous,
      current,
    };
  }

  function diffSnapshots(previousSnapshot, currentSnapshot) {
    const previous = snapshotMap(previousSnapshot);
    const current = snapshotMap(currentSnapshot);
    const events = [];
    const detectedAt = currentSnapshot.capturedAt;

    const addedUids = [...current.keys()]
      .filter((uid) => !previous.has(uid))
      .sort();
    for (const uid of addedUids) {
      const record = current.get(uid);
      events.push(
        makeEvent(
          EVENT.VISIBLE_FOLLOWING_ADDED,
          detectedAt,
          uid,
          record.screenName,
          { visible: false },
          { visible: true },
          events.length
        )
      );
    }

    const disappearedUids = [...previous.keys()]
      .filter((uid) => !current.has(uid))
      .sort();
    for (const uid of disappearedUids) {
      const record = previous.get(uid);
      events.push(
        makeEvent(
          EVENT.VISIBLE_FOLLOWING_DISAPPEARED,
          detectedAt,
          uid,
          record.screenName,
          { visible: true },
          { visible: false },
          events.length
        )
      );
    }

    const sharedUids = [...current.keys()]
      .filter((uid) => previous.has(uid))
      .sort();
    for (const uid of sharedUids) {
      const before = previous.get(uid);
      const after = current.get(uid);

      if (before.screenName !== after.screenName) {
        events.push(
          makeEvent(
            EVENT.SCREEN_NAME_CHANGED,
            detectedAt,
            uid,
            after.screenName,
            { screenName: before.screenName },
            { screenName: after.screenName },
            events.length
          )
        );
      }
      if (before.followsMe === false && after.followsMe === true) {
        events.push(
          makeEvent(
            EVENT.FOLLOW_ME_GAINED,
            detectedAt,
            uid,
            after.screenName,
            { followsMe: false },
            { followsMe: true },
            events.length
          )
        );
      } else if (before.followsMe === true && after.followsMe === false) {
        events.push(
          makeEvent(
            EVENT.FOLLOW_ME_LOST,
            detectedAt,
            uid,
            after.screenName,
            { followsMe: true },
            { followsMe: false },
            events.length
          )
        );
      }
    }

    return events;
  }

  function prepareSuccessfulUpdate(ownerUid, previousState, snapshot) {
    if (previousState.ownerUid !== ownerUid) {
      return { ok: false, failureKind: "STORAGE_ERROR", reason: "OWNER_UID_MISMATCH" };
    }
    const baselineCreated = previousState.latestSnapshot === null;
    const newEvents = baselineCreated
      ? []
      : diffSnapshots(previousState.latestSnapshot, snapshot);
    return {
      ok: true,
      baselineCreated,
      newEvents,
      state: {
        schemaVersion: SCHEMA_VERSION,
        ownerUid,
        latestSnapshot: snapshot,
        events: [...previousState.events, ...newEvents],
      },
    };
  }

  function markEventsReadByIds(state, eventIds) {
    if (!(eventIds instanceof Set) || eventIds.size === 0) return state;
    return {
      ...state,
      events: state.events.map((event) =>
        eventIds.has(event.id) && !event.read ? { ...event, read: true } : event
      ),
    };
  }

  // Unread is derived from events[].read on demand. No unread counter is persisted,
  // and nothing here may change read state.
  function countUnreadEvents(events) {
    return events.filter((event) => !event.read).length;
  }

  function formatUnreadBadge(unreadEventCount) {
    if (!Number.isSafeInteger(unreadEventCount) || unreadEventCount <= 0) {
      return null;
    }
    return unreadEventCount > 99 ? "99+" : String(unreadEventCount);
  }

  // Read-only derivation over the already validated snapshot and stored events.
  // Current counts describe the latest snapshot; historical counts are event
  // occurrences, so one UID can contribute several times to the same type.
  function deriveRelationshipOverview(state) {
    const historicalEventCounts = {};
    for (const type of Object.values(EVENT)) historicalEventCounts[type] = 0;
    for (const event of state.events) {
      if (hasOwn(historicalEventCounts, event.type)) {
        historicalEventCounts[event.type] += 1;
      }
    }

    const snapshot = state.latestSnapshot;
    let current = null;
    if (snapshot !== null) {
      // Every snapshot record is an account the user follows, so "one-way" is
      // exactly the visible records not observed as following back.
      const mutual = snapshot.records.filter((record) => record.followsMe).length;
      current = {
        capturedAt: snapshot.capturedAt,
        visibleFollowing: snapshot.visibleCount,
        mutual,
        oneWay: snapshot.visibleCount - mutual,
      };
    }

    return {
      hasBaseline: snapshot !== null,
      current,
      totalEvents: state.events.length,
      unreadEvents: countUnreadEvents(state.events),
      historicalEventCounts,
    };
  }

  function checkScanFreshness(state, snapshot) {
    if (state.latestSnapshot === null) return { ok: true };
    const storedTime = Date.parse(state.latestSnapshot.capturedAt);
    const scanTime = Date.parse(snapshot.capturedAt);
    if (!Number.isFinite(storedTime) || !Number.isFinite(scanTime)) {
      return {
        ok: false,
        failureKind: "STORAGE_ERROR",
        reason: "INVALID_SNAPSHOT_TIMESTAMP",
      };
    }
    if (storedTime > scanTime) {
      return { ok: false, failureKind: "STALE_SCAN" };
    }
    return { ok: true };
  }

  async function performUpdate(
    onProgress,
    beforeFirstRequest,
    isCancelled,
    options = {}
  ) {
    const uidResult = determineCurrentUid();
    if (!uidResult.ok) return uidResult;

    // The snapshot this scan will be diffed against is read before the first
    // request. Only the snapshot is compared at commit time, not the whole
    // stored value: marking events read during a scan is legitimate and is
    // merged below, while a snapshot another tab saved or restored meanwhile
    // makes this scan's pages older than the stored ones in an unknowable way.
    const baseline = loadState(uidResult.uid);
    if (!baseline.ok) return baseline;
    const scanStartSnapshot = JSON.stringify(baseline.state.latestSnapshot);

    const scan = await scanWithVerifiedSession(
      uidResult.uid, "RADAR_SCAN_CANCELLED",
      () => scanFollowing(uidResult.uid, onProgress, isCancelled, options),
      { isCancelled, cancelSignal: options.cancelSignal, beforeFirstRequest }
    );
    if (!scan.ok) return scan;

    // The scan is finished before the lock is taken. Everything below is a short
    // local transaction over state read inside the lock. A snapshot that is no
    // longer the scan-start one discards the scan whole: no diff, no events, no
    // write. Completion time alone cannot order two overlapping scans.
    const committed = await withFriendRadarStateLock(
      uidResult.uid,
      async () => {
        if (typeof isCancelled === "function" && isCancelled()) {
          return {
            ok: false,
            failureKind: "RADAR_SCAN_CANCELLED",
            requestsMade: scan.requestsMade,
          };
        }
        if (!isCurrentOwner(uidResult.uid)) {
          return { ok: false, failureKind: "ACCOUNT_CHANGED_DURING_SCAN" };
        }
        const loaded = loadState(uidResult.uid);
        if (!loaded.ok) return loaded;
        if (JSON.stringify(loaded.state.latestSnapshot) !== scanStartSnapshot) {
          return {
            ok: false,
            failureKind: "CONCURRENT_MODIFICATION",
            reason: "SNAPSHOT_CHANGED_DURING_SCAN",
          };
        }

        const freshness = checkScanFreshness(loaded.state, scan.snapshot);
        if (!freshness.ok) return freshness;

        const prepared = prepareSuccessfulUpdate(
          uidResult.uid,
          loaded.state,
          scan.snapshot
        );
        if (!prepared.ok) return prepared;

        const persisted = persistState(uidResult.uid, prepared.state, loaded.raw);
        if (!persisted.ok) return persisted;
        return { ok: true, prepared };
      }
    );
    if (!committed.ok) return committed;
    const prepared = committed.prepared;
    notifyScanCommit(uidResult.uid);

    return {
      ok: true,
      ownerUid: uidResult.uid,
      snapshot: scan.snapshot,
      requestsMade: scan.requestsMade,
      reportedTotalChanged: scan.reportedTotalChanged === true,
      baselineCreated: prepared.baselineCreated,
      newEvents: prepared.newEvents,
      totalStoredEvents: prepared.state.events.length,
    };
  }
