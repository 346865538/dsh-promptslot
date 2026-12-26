# dsh-promptslot

[English](#english) | **简体中文**

**暂存常用提示词，一键插入。** 一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）插件，在对话框工具栏添加 `prompt` 按钮，把你反复输入的提示词保存起来，点击即可插入当前会话的输入框。

![对话框工具栏中的 prompt 按钮与下拉面板，点击条目即可插入输入框](docs/preview.svg)

## 解决什么问题

每次开新会话，那些常用的提示词都要重新敲一遍：固定的角色设定、代码规范、输出格式要求、排查问题的套路……复制粘贴要来回切换窗口，笔记软件里翻找又打断思路。

**dsh-promptslot 把它们放在触手可及的地方**：保存一次，所有会话共用一份。

## 功能

- **一键插入**：点击条目，原文插入当前输入框，不自动发送。前 9 条支持数字键 `1`–`9` 快速插入。
- **键盘操作**：`↑` `↓` 在条目间移动焦点，`Home` / `End` 跳到首尾条目，`Alt` + `↑` `↓` 调整顺序，`Esc` 关闭面板。
- **拖拽排序**：直接拖动条目调整顺序，顺序与编号保持一致。
- **宿主端存储**：提示词保存在 DSH 宿主，连到同一宿主的浏览器和设备共用一份，不随浏览器缓存丢失。
- **旧数据自动迁移**：早期版本存在浏览器本地的提示词，首次加载时自动导入，无需手动处理。
- **中文 / 英文界面**。

## 使用

1. 点击对话框工具栏的 `prompt` 按钮打开面板。
2. 点击「新增提示词」，粘贴或输入内容（支持多行），然后「保存」。
3. 需要时点击条目，或按对应的数字键插入。

## 安装

```bash
git clone https://github.com/346865538/dsh-promptslot.git
```

在 DSH 中打开 **Plugins** → **Add plugin**，选择克隆下来的 `dsh-promptslot` 目录即可。

要求 DSH `0.3.0-rc.4` 或更高版本。无需安装依赖。

## 限制

- 最多保存 100 条提示词，每条最多 20,000 字符。
- 相同内容的提示词不能重复保存。
- 输入框正在处理消息（提交、发送中）时，面板会暂时禁用插入。
- 数字键 `1`–`9` 仅在面板打开、且光标不在文本输入区时生效。

## 许可证

采用 [MIT + No Capture License (MITNC-1.1)](LICENSE)。

- **源码可用，但不是 OSI 认证的开源许可证**：对绝大多数人来说条款与 MIT 相同，可以自由使用、修改、分发，也可商用。
- **例外**：对「被排除方」（Excluded Party）不授予任何权利。被排除方指在公开的第三方作品上训练通用模型、却对公开模型施加研究限制或设置邀请制门控的实体，详见许可证第 2 节。
- **保留下限**：再分发时须保留版权声明、完整许可证文本和 SPDX 标识。

## English

**Save the prompts you keep retyping. Insert them in one click.** A plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) that adds a `prompt` chip to the composer tool row, keeping your reusable prompts one click away in every session.

![The prompt chip in the composer tool row and its drop-down panel](docs/preview.svg)

### The problem

Every new session means retyping the same prompts: your go-to persona, coding conventions, output formats, troubleshooting checklists. Copy-pasting means switching windows; digging through notes breaks your flow.

**dsh-promptslot keeps them at hand** — saved once, shared by all your sessions.

### Features

- **One-click insert**: click a prompt to insert its exact text into the current draft; nothing is sent automatically. The first nine prompts can be inserted with keys `1`–`9`.
- **Keyboard support**: `↑` `↓` to move focus between prompts, `Home` / `End` to jump to the first or last prompt, `Alt` + `↑` `↓` to reorder, `Esc` to close.
- **Drag to reorder**: drag prompts into the order you want; numbering follows.
- **Host-side storage**: prompts live in the DSH host, so every browser and device connected to the same host shares one list — and clearing browser data does not lose them.
- **Automatic migration**: prompts saved by earlier versions in browser-local storage are imported on first load.
- **Chinese / English UI**.

### Usage

1. Click the `prompt` chip in the composer tool row.
2. Click **Add prompt**, paste or type the text (multi-line is supported), then **Save**.
3. Click a prompt, or press its number key, to insert it.

### Install

```bash
git clone https://github.com/346865538/dsh-promptslot.git
```

In DSH, open **Plugins** → **Add plugin** and select the cloned `dsh-promptslot` directory.

Requires DSH `0.3.0-rc.4` or later. No dependencies to install.

### Limits

- Up to 100 prompts, 20,000 characters each.
- Duplicate prompts are rejected.
- Insertion is temporarily disabled while the input box is submitting or sending a message.
- Number keys `1`–`9` work only while the panel is open and the focus is not in a text field.

### License

Licensed under the [MIT + No Capture License (MITNC-1.1)](LICENSE).

- **Source-available, not an OSI-approved open-source license**: for almost everyone the terms are the same as MIT — use, modify, distribute, and commercial use are all allowed.
- **The exception**: no rights are granted to an "Excluded Party" — an entity that trains general-purpose models on publicly available third-party works while imposing research restrictions or invitation-only gating on its public models. See Section 2 of the license.
- **What you must keep**: redistributions must retain the copyright notice, the full license text, and the SPDX identifier.
