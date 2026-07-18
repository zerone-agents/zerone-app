import type { CliToolDefinition } from '@/types';
import { CDN } from '@/lib/cdn';

export const CLI_TOOLS_CATALOG: CliToolDefinition[] = [
  {
    id: 'ffmpeg',
    name: 'FFmpeg',
    binNames: ['ffmpeg', 'ffprobe'],
    summaryZh: '音视频处理瑞士军刀，支持转码、剪辑、合并、流处理',
    summaryEn: 'Swiss army knife for audio/video — transcode, trim, merge, stream',
    categories: ['media'],
    installMethods: [
      { method: 'brew', command: 'brew install ffmpeg', platforms: ['darwin', 'linux'] },
    ],
    setupType: 'simple',
    detailIntro: {
      zh: 'FFmpeg 是强大的开源音视频处理工具，支持几乎所有格式的转码、剪辑、合并、滤镜处理和流媒体操作。Agent 可以帮你生成复杂的 FFmpeg 命令。',
      en: 'FFmpeg is a powerful open-source audio/video processing tool. It supports transcoding, trimming, merging, filtering, and streaming for virtually all formats. The Agent can help generate complex FFmpeg commands.',
    },
    useCases: {
      zh: ['视频格式转换（MP4/MKV/WebM 互转）', '音频提取和转码', '视频剪辑和拼接', '添加字幕和水印', '调整分辨率和码率'],
      en: ['Video format conversion (MP4/MKV/WebM)', 'Audio extraction and transcoding', 'Video trimming and concatenation', 'Add subtitles and watermarks', 'Adjust resolution and bitrate'],
    },
    guideSteps: {
      zh: ['安装 FFmpeg（推荐使用 Homebrew）', '安装完成后在终端输入 ffmpeg -version 验证', '在对话中描述你的音视频处理需求，Agent 会生成对应命令'],
      en: ['Install FFmpeg (Homebrew recommended)', 'Verify by running ffmpeg -version in terminal', 'Describe your audio/video task in chat — the Agent will generate the command'],
    },
    examplePrompts: [
      { label: 'Convert to MP4', promptZh: '把 input.mov 转换成 MP4 格式，保持原始质量', promptEn: 'Convert input.mov to MP4 format, keeping original quality' },
      { label: 'Extract audio', promptZh: '从视频文件中提取音频并保存为 MP3', promptEn: 'Extract audio from a video file and save as MP3' },
      { label: 'Compress video', promptZh: '将视频压缩到 10MB 以内，尽量保持画质', promptEn: 'Compress video to under 10MB while maintaining quality' },
    ],
    homepage: 'https://ffmpeg.org',
    repoUrl: 'https://github.com/FFmpeg/FFmpeg',
    officialDocsUrl: 'https://ffmpeg.org/documentation.html',
  },
  {
    id: 'jq',
    name: 'jq',
    binNames: ['jq'],
    summaryZh: '轻量级 JSON 处理器，支持查询、过滤、转换',
    summaryEn: 'Lightweight JSON processor — query, filter, transform',
    categories: ['data'],
    installMethods: [
      { method: 'brew', command: 'brew install jq', platforms: ['darwin', 'linux'] },
    ],
    setupType: 'simple',
    detailIntro: {
      zh: 'jq 是命令行下的 JSON 处理利器，可以对 JSON 数据进行查询、过滤、映射和格式化。适合处理 API 响应、配置文件和日志分析。',
      en: 'jq is a powerful command-line JSON processor for querying, filtering, mapping, and formatting JSON data. Great for API responses, config files, and log analysis.',
    },
    useCases: {
      zh: ['解析和格式化 JSON 数据', '从 API 响应中提取特定字段', '批量转换 JSON 文件', '分析 JSON 格式的日志'],
      en: ['Parse and format JSON data', 'Extract specific fields from API responses', 'Batch transform JSON files', 'Analyze JSON-formatted logs'],
    },
    guideSteps: {
      zh: ['安装 jq', '运行 jq --version 验证安装', '使用管道将 JSON 数据传给 jq 处理'],
      en: ['Install jq', 'Verify with jq --version', 'Pipe JSON data to jq for processing'],
    },
    examplePrompts: [
      { label: 'Parse JSON', promptZh: '用 jq 从 package.json 中提取所有依赖名称', promptEn: 'Use jq to extract all dependency names from package.json' },
      { label: 'Filter array', promptZh: '用 jq 过滤 JSON 数组中 status 为 active 的项目', promptEn: 'Use jq to filter JSON array items where status is active' },
    ],
    homepage: 'https://jqlang.github.io/jq/',
    repoUrl: 'https://github.com/jqlang/jq',
    officialDocsUrl: 'https://jqlang.github.io/jq/manual/',
  },
  {
    id: 'ripgrep',
    name: 'ripgrep',
    binNames: ['rg'],
    summaryZh: '极速文本搜索工具，比 grep 快数倍',
    summaryEn: 'Ultra-fast text search tool — orders of magnitude faster than grep',
    categories: ['search'],
    installMethods: [
      { method: 'brew', command: 'brew install ripgrep', platforms: ['darwin', 'linux'] },
      { method: 'cargo', command: 'cargo install ripgrep', platforms: ['darwin', 'linux', 'win32'] },
    ],
    setupType: 'simple',
    detailIntro: {
      zh: 'ripgrep (rg) 是一个面向行的搜索工具，递归搜索当前目录中的正则表达式模式。它默认尊重 .gitignore 规则，速度极快。',
      en: 'ripgrep (rg) is a line-oriented search tool that recursively searches directories for regex patterns. It respects .gitignore rules by default and is extremely fast.',
    },
    useCases: {
      zh: ['在代码库中搜索特定模式', '查找包含特定文本的文件', '替代 grep 进行大规模搜索', '搜索时自动跳过 .gitignore 中的文件'],
      en: ['Search codebases for specific patterns', 'Find files containing specific text', 'Replace grep for large-scale searches', 'Auto-skip .gitignore files during search'],
    },
    guideSteps: {
      zh: ['安装 ripgrep', '运行 rg --version 验证安装', '使用 rg "pattern" 搜索当前目录'],
      en: ['Install ripgrep', 'Verify with rg --version', 'Use rg "pattern" to search current directory'],
    },
    examplePrompts: [
      { label: 'Search code', promptZh: '用 ripgrep 在项目中搜索所有 TODO 注释', promptEn: 'Use ripgrep to find all TODO comments in the project' },
      { label: 'Find usage', promptZh: '用 rg 搜索某个函数在哪些文件中被调用', promptEn: 'Use rg to find which files call a specific function' },
    ],
    homepage: 'https://github.com/BurntSushi/ripgrep',
    repoUrl: 'https://github.com/BurntSushi/ripgrep',
  },
  {
    id: 'yt-dlp',
    name: 'yt-dlp',
    binNames: ['yt-dlp'],
    summaryZh: '功能强大的视频下载工具，支持数千个网站',
    summaryEn: 'Powerful video downloader supporting thousands of websites',
    categories: ['download', 'media'],
    installMethods: [
      { method: 'brew', command: 'brew install yt-dlp', platforms: ['darwin', 'linux'] },
      { method: 'pipx', command: 'pipx install yt-dlp', platforms: ['darwin', 'linux', 'win32'] },
    ],
    setupType: 'simple',
    detailIntro: {
      zh: 'yt-dlp 是 youtube-dl 的活跃分支，支持从数千个网站下载视频和音频。功能包括格式选择、字幕下载、播放列表处理等。',
      en: 'yt-dlp is an actively maintained fork of youtube-dl, supporting video/audio downloads from thousands of websites. Features include format selection, subtitle download, playlist handling, and more.',
    },
    useCases: {
      zh: ['下载在线视频', '提取视频中的音频', '下载字幕文件', '批量下载播放列表'],
      en: ['Download online videos', 'Extract audio from videos', 'Download subtitles', 'Batch download playlists'],
    },
    guideSteps: {
      zh: ['安装 yt-dlp', '运行 yt-dlp --version 验证安装', '使用 yt-dlp URL 下载视频'],
      en: ['Install yt-dlp', 'Verify with yt-dlp --version', 'Use yt-dlp URL to download videos'],
    },
    examplePrompts: [
      { label: 'Download video', promptZh: '用 yt-dlp 下载这个视频的最高画质版本', promptEn: 'Use yt-dlp to download the highest quality version of this video' },
      { label: 'Extract audio', promptZh: '用 yt-dlp 只下载音频并转为 MP3', promptEn: 'Use yt-dlp to download audio only and convert to MP3' },
    ],
    homepage: 'https://github.com/yt-dlp/yt-dlp',
    repoUrl: 'https://github.com/yt-dlp/yt-dlp',
    officialDocsUrl: 'https://github.com/yt-dlp/yt-dlp#readme',
  },
  {
    id: 'pandoc',
    name: 'Pandoc',
    binNames: ['pandoc'],
    summaryZh: '通用文档格式转换器，支持 Markdown/HTML/PDF/DOCX 等',
    summaryEn: 'Universal document converter — Markdown, HTML, PDF, DOCX, and more',
    categories: ['document'],
    installMethods: [
      { method: 'brew', command: 'brew install pandoc', platforms: ['darwin', 'linux'] },
    ],
    setupType: 'simple',
    detailIntro: {
      zh: 'Pandoc 是一个通用的文档格式转换器，支持 Markdown、HTML、LaTeX、PDF、DOCX、EPUB 等数十种格式之间的相互转换。',
      en: 'Pandoc is a universal document converter supporting dozens of formats including Markdown, HTML, LaTeX, PDF, DOCX, EPUB, and more.',
    },
    useCases: {
      zh: ['Markdown 转 PDF/DOCX', 'HTML 转 Markdown', '批量文档格式转换', '生成电子书（EPUB）'],
      en: ['Markdown to PDF/DOCX', 'HTML to Markdown', 'Batch document conversion', 'Generate ebooks (EPUB)'],
    },
    guideSteps: {
      zh: ['运行 brew install pandoc 安装', '安装完成后即可在对话中使用', '让 AI 帮你转换文档格式'],
      en: ['Install with brew install pandoc', 'Once installed, use it in conversations', 'Ask AI to convert document formats for you'],
    },
    examplePrompts: [
      { label: 'MD to PDF', promptZh: '用 pandoc 把 README.md 转成 PDF', promptEn: 'Use pandoc to convert README.md to PDF' },
      { label: 'HTML to MD', promptZh: '用 pandoc 把网页 HTML 转成 Markdown', promptEn: 'Use pandoc to convert HTML page to Markdown' },
    ],
    homepage: 'https://pandoc.org',
    repoUrl: 'https://github.com/jgm/pandoc',
    officialDocsUrl: 'https://pandoc.org/MANUAL.html',
  },
  {
    id: 'imagemagick',
    name: 'ImageMagick',
    binNames: ['magick', 'convert'],
    summaryZh: '强大的图片处理工具，支持格式转换、缩放、裁剪、特效',
    summaryEn: 'Powerful image processing tool — convert, resize, crop, effects',
    categories: ['media'],
    installMethods: [
      { method: 'brew', command: 'brew install imagemagick', platforms: ['darwin', 'linux'] },
    ],
    setupType: 'simple',
    detailIntro: {
      zh: 'ImageMagick 是一个功能丰富的图片处理套件，支持 200+ 种图片格式的读写和转换，以及缩放、裁剪、旋转、合成、特效等操作。',
      en: 'ImageMagick is a feature-rich image processing suite supporting 200+ image formats for reading, writing, converting, resizing, cropping, compositing, and applying effects.',
    },
    useCases: {
      zh: ['批量图片格式转换', '图片缩放和裁剪', '添加水印和文字', '图片拼接和合成', 'PDF 转图片'],
      en: ['Batch image format conversion', 'Image resizing and cropping', 'Add watermarks and text', 'Image montage and compositing', 'PDF to image conversion'],
    },
    guideSteps: {
      zh: ['安装 ImageMagick', '运行 magick --version 验证安装', '使用 magick convert input.png output.jpg 转换图片'],
      en: ['Install ImageMagick', 'Verify with magick --version', 'Use magick convert input.png output.jpg to convert images'],
    },
    examplePrompts: [
      { label: 'Batch resize', promptZh: '用 ImageMagick 批量将文件夹中的图片缩放到 800px 宽', promptEn: 'Use ImageMagick to batch resize images in a folder to 800px wide' },
      { label: 'Add watermark', promptZh: '用 ImageMagick 给图片添加文字水印', promptEn: 'Use ImageMagick to add text watermark to images' },
    ],
    homepage: 'https://imagemagick.org',
    repoUrl: 'https://github.com/ImageMagick/ImageMagick',
    officialDocsUrl: 'https://imagemagick.org/script/command-line-processing.php',
  },
  {
    id: 'git',
    name: 'Git',
    binNames: ['git'],
    summaryZh: '分布式版本控制系统，代码协作的基础工具',
    summaryEn: 'Distributed version control system — the foundation of code collaboration',
    categories: ['productivity'],
    installMethods: [],
    setupType: 'simple',
    detailIntro: {
      zh: 'Git 是全球最广泛使用的分布式版本控制系统，用于跟踪代码变更、协作开发和分支管理。几乎所有软件开发项目都依赖 Git 进行版本管理。',
      en: 'Git is the world\'s most widely used distributed version control system for tracking code changes, collaborative development, and branch management. Nearly all software projects rely on Git for version control.',
    },
    useCases: {
      zh: ['代码版本管理', '分支创建和合并', '查看提交历史和差异', '远程仓库同步（push/pull）', '解决合并冲突'],
      en: ['Code version management', 'Branch creation and merging', 'View commit history and diffs', 'Remote repo sync (push/pull)', 'Resolve merge conflicts'],
    },
    guideSteps: {
      zh: ['系统通常已预装 Git', '运行 git --version 验证', '在对话中描述版本控制需求，Agent 会生成对应命令'],
      en: ['Usually pre-installed on system', 'Verify with git --version', 'Describe your version control needs in chat — the Agent will generate the command'],
    },
    examplePrompts: [
      { label: 'View history', promptZh: '用 git 查看最近 10 条提交记录', promptEn: 'Use git to view the last 10 commits' },
      { label: 'Create branch', promptZh: '用 git 创建一个新分支并切换过去', promptEn: 'Use git to create and switch to a new branch' },
    ],
    homepage: 'https://git-scm.com',
    repoUrl: 'https://github.com/git/git',
    officialDocsUrl: 'https://git-scm.com/doc',
  },
  {
    id: 'python3',
    name: 'Python 3',
    binNames: ['python3'],
    summaryZh: '通用编程语言，广泛用于数据处理、自动化和 AI',
    summaryEn: 'General-purpose programming language — data processing, automation, AI',
    categories: ['data', 'productivity'],
    installMethods: [
      { method: 'brew', command: 'brew install python3', platforms: ['darwin', 'linux'] },
    ],
    setupType: 'simple',
    detailIntro: {
      zh: 'Python 是一种解释型高级编程语言，以简洁的语法和丰富的标准库著称。广泛应用于数据处理、自动化脚本、Web 开发和人工智能。Agent 可以帮你编写和运行 Python 脚本。',
      en: 'Python is an interpreted high-level programming language known for its clean syntax and rich standard library. Widely used for data processing, automation scripts, web development, and AI. The Agent can help write and run Python scripts.',
    },
    useCases: {
      zh: ['编写数据处理脚本', '批量文件操作和重命名', '调用 API 和处理 JSON', '数学计算和数据转换', '快速原型和验证想法'],
      en: ['Write data processing scripts', 'Batch file operations and renaming', 'Call APIs and process JSON', 'Math calculations and data transforms', 'Quick prototyping and idea validation'],
    },
    guideSteps: {
      zh: ['macOS 通常已预装 python3', '运行 python3 --version 验证', '在对话中描述需求，Agent 会生成 Python 脚本'],
      en: ['Usually pre-installed on macOS', 'Verify with python3 --version', 'Describe your needs in chat — the Agent will generate Python scripts'],
    },
    examplePrompts: [
      { label: 'Parse CSV', promptZh: '用 Python 读取 CSV 文件并统计每列的平均值', promptEn: 'Use Python to read a CSV file and calculate column averages' },
      { label: 'Batch rename', promptZh: '用 Python 批量重命名文件夹中的图片', promptEn: 'Use Python to batch rename images in a folder' },
    ],
    homepage: 'https://www.python.org',
    repoUrl: 'https://github.com/python/cpython',
    officialDocsUrl: 'https://docs.python.org/3/',
  },
  {
    id: 'node',
    name: 'Node.js',
    binNames: ['node'],
    summaryZh: 'JavaScript 运行时，适合构建工具和脚本自动化',
    summaryEn: 'JavaScript runtime — great for build tools and script automation',
    categories: ['productivity'],
    installMethods: [
      { method: 'brew', command: 'brew install node', platforms: ['darwin', 'linux'] },
    ],
    setupType: 'simple',
    detailIntro: {
      zh: 'Node.js 是一个基于 Chrome V8 引擎的 JavaScript 运行时，用于构建高性能网络应用和工具链。npm 生态系统拥有超过 200 万个包，是前端和全栈开发的核心工具。',
      en: 'Node.js is a JavaScript runtime built on Chrome\'s V8 engine for building high-performance network apps and toolchains. The npm ecosystem has over 2 million packages — a core tool for frontend and full-stack development.',
    },
    useCases: {
      zh: ['运行 JavaScript 脚本', '使用 npm/yarn 管理项目依赖', '运行构建工具和开发服务器', '编写命令行工具'],
      en: ['Run JavaScript scripts', 'Manage project dependencies with npm/yarn', 'Run build tools and dev servers', 'Write command-line utilities'],
    },
    guideSteps: {
      zh: ['安装 Node.js（推荐使用 Homebrew）', '运行 node --version 验证安装', '在对话中描述需求，Agent 会生成对应的 JS 脚本或命令'],
      en: ['Install Node.js (Homebrew recommended)', 'Verify with node --version', 'Describe your needs in chat — the Agent will generate JS scripts or commands'],
    },
    examplePrompts: [
      { label: 'Run script', promptZh: '用 Node.js 运行一段 JSON 数据处理脚本', promptEn: 'Use Node.js to run a JSON data processing script' },
      { label: 'NPM install', promptZh: '帮我初始化一个新项目并安装所需依赖', promptEn: 'Help me initialize a new project and install dependencies' },
    ],
    homepage: 'https://nodejs.org',
    repoUrl: 'https://github.com/nodejs/node',
    officialDocsUrl: 'https://nodejs.org/docs/latest/api/',
  },
  {
    id: 'gh',
    name: 'GitHub CLI',
    binNames: ['gh'],
    summaryZh: 'GitHub 官方命令行工具，管理 PR、Issue 和 Actions',
    summaryEn: 'Official GitHub CLI — manage PRs, Issues, and Actions',
    categories: ['productivity'],
    installMethods: [
      { method: 'brew', command: 'brew install gh', platforms: ['darwin', 'linux'] },
    ],
    setupType: 'simple',
    detailIntro: {
      zh: 'GitHub CLI (gh) 是 GitHub 官方命令行工具，可以直接在终端中创建 Pull Request、管理 Issue、查看 Actions 运行状态等，无需打开浏览器。',
      en: 'GitHub CLI (gh) is the official command-line tool for GitHub. Create PRs, manage Issues, check Actions status, and more — all from the terminal without opening a browser.',
    },
    useCases: {
      zh: ['创建和管理 Pull Request', '查看和评论 Issue', '触发和监控 GitHub Actions', '查看仓库统计信息'],
      en: ['Create and manage Pull Requests', 'View and comment on Issues', 'Trigger and monitor GitHub Actions', 'View repository statistics'],
    },
    guideSteps: {
      zh: ['安装 GitHub CLI', '运行 gh auth login 登录 GitHub', '运行 gh repo view 等命令操作仓库'],
      en: ['Install GitHub CLI', 'Log in with gh auth login', 'Use commands like gh repo view to manage repos'],
    },
    examplePrompts: [
      { label: 'Create PR', promptZh: '用 gh 为当前分支创建一个 Pull Request', promptEn: 'Use gh to create a Pull Request for the current branch' },
      { label: 'View actions', promptZh: '用 gh 查看最近的 GitHub Actions 运行状态', promptEn: 'Use gh to check recent GitHub Actions run status' },
    ],
    homepage: 'https://cli.github.com',
    repoUrl: 'https://github.com/cli/cli',
    officialDocsUrl: 'https://docs.github.com/en/github-cli',
  },
  {
    id: 'officecli',
    name: 'officecli',
    binNames: ['officecli'],
    summaryZh: 'AI 友好的 Office 文档 CLI，支持创建、编辑、查看 .docx/.xlsx/.pptx。**Important:** 操作完成后需执行 officecli close 释放文件锁。',
    summaryEn: 'AI-friendly CLI for Office documents — create, edit, view .docx/.xlsx/.pptx. **Important:** Run officecli close when done to release the file lock.',
    categories: ['document'],
    installMethods: [],
    setupType: 'simple',
    detailIntro: {
      zh: 'officecli 是一个单二进制文件的命令行工具，无需安装 Office 即可创建、编辑和查看 Word、Excel、PowerPoint 文档。支持 L1 读取、L2 DOM 编辑、L3 原始 XML 三层操作模式，完全 AI 友好。操作完成后需执行 officecli close 释放文件锁。',
      en: 'officecli is a single-binary CLI tool for creating, editing, and viewing Word, Excel, and PowerPoint documents without Office installed. Supports L1 read, L2 DOM edit, and L3 raw XML operation modes — fully AI-friendly. Run officecli close when done to release the file lock.',
    },
    useCases: {
      zh: ['创建 Word/Excel/PPT 文档', '编辑文档内容和格式', '提取文档文本和结构', '批量文档处理', '查看文档统计和格式问题'],
      en: ['Create Word/Excel/PPT documents', 'Edit document content and formatting', 'Extract text and structure from documents', 'Batch document processing', 'View document stats and formatting issues'],
    },
    guideSteps: {
      zh: ['应用会自动下载安装 officecli', '安装完成后即可在对话中使用', '让 AI 帮你创建或编辑 Office 文档'],
      en: ['officecli is auto-installed by the app', 'Once installed, use it in conversations', 'Ask AI to create or edit Office documents for you'],
    },
    examplePrompts: [
      { label: 'Create report', promptZh: '用 officecli 创建一个 Word 文档，包含标题和段落', promptEn: 'Use officecli to create a Word document with title and paragraphs' },
      { label: 'Edit slides', promptZh: '用 officecli 修改 PPT 中的文字和颜色', promptEn: 'Use officecli to edit text and colors in a PPT' },
      { label: 'Extract data', promptZh: '用 officecli 从 Excel 中提取特定列的数据', promptEn: 'Use officecli to extract specific column data from Excel' },
    ],
    homepage: 'https://github.com/iOfficeAI/OfficeCLI',
    repoUrl: 'https://github.com/iOfficeAI/OfficeCLI',
    bundled: {
      versionJsonUrl: `${CDN.APPS}/officecli-version.json`,
    },
  },
  {
    id: 'lark-cli',
    name: 'Lark CLI',
    binNames: ['lark-cli'],
    summaryZh: '飞书/Lark 官方 CLI，覆盖消息、文档、表格、日历、任务等 200+ 命令',
    summaryEn: 'Official Lark/Feishu CLI — 200+ commands for messenger, docs, sheets, calendar, tasks, and more',
    categories: ['productivity'],
    installMethods: [
      { method: 'npm', command: 'npx @larksuite/cli@latest install', platforms: ['darwin', 'linux', 'win32'] },
    ],
    setupType: 'needs_auth',
    detailIntro: {
      zh: 'Lark CLI 是飞书/Lark 官方命令行工具，由 larksuite 团队维护。覆盖消息、文档、多维表格、电子表格、幻灯片、日历、邮件、任务、会议等 18 个业务领域，提供 200+ 命令和 26 个 AI Agent Skills。支持三层命令架构：快捷命令（+前缀）、API 命令、原始 API 调用。',
      en: 'Lark CLI is the official Lark/Feishu command-line tool maintained by the larksuite team. It covers 18 business domains including messenger, docs, base, sheets, slides, calendar, mail, tasks, and meetings — with 200+ commands and 26 AI Agent Skills. Features a three-layer command architecture: shortcuts (+prefix), API commands, and raw API calls.',
    },
    useCases: {
      zh: ['发送和管理飞书消息', '创建和编辑云文档、电子表格', '管理多维表格数据和视图', '查看和创建日历事件', '管理任务和任务列表', '上传下载云空间文件', '搜索文档和消息', '查看邮件和审批'],
      en: ['Send and manage Lark messages', 'Create and edit docs, spreadsheets', 'Manage Base tables, fields, and records', 'View and create calendar events', 'Manage tasks and tasklists', 'Upload/download Drive files', 'Search docs and messages', 'Browse mail and approvals'],
    },
    guideSteps: {
      zh: ['运行 npx @larksuite/cli@latest install 安装', '运行 lark-cli config init 配置应用凭证', '运行 lark-cli auth login --recommend 登录', '运行 lark-cli auth status 验证登录状态'],
      en: ['Install with npx @larksuite/cli@latest install', 'Configure app credentials: lark-cli config init', 'Login: lark-cli auth login --recommend', 'Verify: lark-cli auth status'],
    },
    examplePrompts: [
      { label: 'Calendar agenda', promptZh: '用 lark-cli 查看今天的日历日程', promptEn: 'Use lark-cli to view today\'s calendar agenda' },
      { label: 'Send message', promptZh: '用 lark-cli 给某个群聊发送一条消息', promptEn: 'Use lark-cli to send a message to a group chat' },
      { label: 'Search docs', promptZh: '用 lark-cli 搜索飞书云文档中包含关键词的文档', promptEn: 'Use lark-cli to search Lark docs for a keyword' },
    ],
    homepage: 'https://github.com/larksuite/cli',
    repoUrl: 'https://github.com/larksuite/cli',
    officialDocsUrl: 'https://github.com/larksuite/cli#readme',
  },
];

export const EXTRA_WELL_KNOWN_BINS: Array<[string, string, string]> = [
  ['git', 'Git', 'git'],
  ['python3', 'Python 3', 'python3'],
  ['node', 'Node.js', 'node'],
  ['gh', 'GitHub CLI', 'gh'],
  ['lark-cli', 'Lark CLI', 'lark-cli'],
];
