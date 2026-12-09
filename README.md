# 🚀 Tieba Sign Assistant (百度贴吧自动签到助手)

[![GitHub stars](https://img.shields.io/github/stars/noahacgn/tieba-sign-assistant?style=social)](https://github.com/noahacgn/tieba-sign-assistant)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Script Manager](https://img.shields.io/badge/Script-Tampermonkey-green.svg)](https://www.tampermonkey.net/)
[![GitHub Actions](https://img.shields.io/badge/Automation-GitHub%20Actions-2088FF.svg)](.github/workflows/tieba-sign.yml)
[![Version](https://img.shields.io/badge/Version-0.1.1-blue.svg)]()

> **如果觉得好用，请移步 [GitHub 仓库](https://github.com/noahacgn/tieba-sign-assistant) 点个 Star ⭐️ 支持一下！**

一个百度贴吧自动签到工具，同时提供 **GitHub Actions 定时全自动签到** 与 **Tampermonkey 浏览器油猴脚本** 两种使用方式。采用移动端接口模拟，支持一键签到与智能逐吧补签。

## ✨ 特性 (Features)

*   **🤖 双模式运行**:
    *   **GitHub Actions 全自动模式**：零外部依赖（纯 Node.js），每天早晚自动定时签到，支持多账号、失败自动重试与 GitHub 原生失败邮件提醒。
    *   **Tampermonkey 油猴模式**：浏览器内注入暗黑风可视化悬浮面板，随时手动一键签到并实时查看日志。
*   **📱 移动端伪装**: 模拟百度贴吧客户端 (v12.64.1.1) 协议，签到更稳定，经验更多。
*   **🧠 智能策略**: 
    *   优先尝试网页版“一键签到”接口。
    *   若遇限速或异常，自动降级为“逐个贴吧签到”模式，并对失败贴吧进行重试。
    *   自动跳过已签到或被频控的贴吧。
*   **🔒 安全隐私**:
    *   油猴模式 `BDUSS` 仅保存在本地 (`GM_setValue`)；Actions 模式通过 GitHub Repository Secrets 加密托管，日志全程脱敏。
    *   Actions 默认开启**隐私模式**，不在公开日志与 Job Summary 中输出具体贴吧名称。

## 🤖 方式一：GitHub Actions 全自动签到（推荐）

无需每天手动点击，配置一次即可每天自动执行。

### 1. 配置 `BDUSS` Secret

1.  先参考下方「[获取 BDUSS 方法](#️-获取-bduss-方法)」提取你的百度 `BDUSS`。
2.  在本仓库（或你 Fork / 导入后的仓库）依次打开 **Settings** -> **Secrets and variables** -> **Actions** -> **New repository secret**。
3.  新建 Secret：
    *   **Name**: `BDUSS`
    *   **Secret**: 填入你的 `BDUSS` 值。
    *   *多账号支持*：如果有多个账号，在同一个 `BDUSS` Secret 中**按行分隔**填写即可（每行一个 `BDUSS`，空行会自动忽略）。

### 2. 启用并验证工作流

1.  进入仓库的 **Actions** 页面，选中左侧的 **Tieba Auto Sign**（若是 Fork 仓库，先点击启用 Workflows）。
2.  点击右侧 **Run workflow** 手动执行一次，运行结束后可在当次任务的 **Summary** 面板查看签到统计表格。

### 3. 定时策略、隐私开关与告警说明

*   **定时时间**：每天自动执行 2 次（避开午夜高峰与整点队列）：
    *   `23 23 * * *` (UTC) ≈ **北京时间 07:23**（主力签到）
    *   `23 12 * * *` (UTC) ≈ **北京时间 20:23**（晚间兜底补签，若早上已签完几秒即跳过）
*   **隐私模式（默认开启）**：公开仓库的 Actions 日志对所有人可见，因此默认只输出统计数量与脱敏错误摘要，**隐藏具体贴吧名**。排错时可在手动 **Run workflow** 时勾选 `verbose`，或添加仓库变量 `VERBOSE_LOG=true`（建议仅在私有仓库常开）。
*   **失败提醒**：当 `BDUSS` 过期或重试后仍有贴吧失败时，工作流将以非零状态码结束，GitHub 会自动发送失败邮件提醒。
*   **公开仓库 60 天规则**：GitHub 会在**公开仓库连续 60 天无代码提交**时自动暂停定时工作流（暂停前会发邮件，可在 Actions 页面一键点击 **Enable workflow** 重新启用）。如果希望完全免打扰，可以将仓库导入为**私有仓库（Private）**运行。

### 4. 本地测试（可选）

仓库零 npm 依赖，使用 Node.js 22+ 即可直接运行脚本或内置单元测试：

```bash
# 运行单元测试
node --test scripts/sign.test.mjs

# 本地临时执行签到（PowerShell）
$env:BDUSS="你的BDUSS"; node scripts/sign.mjs
```

## 🛠️ 方式二：Tampermonkey 油猴脚本

### 安装 (Installation)

1.  **安装管理器**: 确保你的浏览器已安装 [Tampermonkey](https://www.tampermonkey.net/) 扩展。
2.  **安装脚本**: [点击此处安装](https://greasyfork.org/zh-CN/scripts/557370-tieba-auto-sign-aiotieba) 或将 `tieba-sign-assistant.user.js` 内容复制到 Tampermonkey 新建脚本中。
3.  **打开贴吧**: 访问 [tieba.baidu.com](https://tieba.baidu.com)。

### 使用指南 (Usage)

1.  **启动面板**: 
    *   脚本加载后，页面右下角会出现一个蓝色悬浮球。
    *   点击悬浮球，或使用脚本菜单“打开/折叠签到面板”展开操作界面。
2.  **配置 BDUSS**:
    *   在面板的 `BDUSS` 输入框中填入你的百度账号 BDUSS。
    *   *注意：脚本不自动获取 BDUSS，需手动填写以确保安全。*
    *   点击 **“保存”** 按钮。
3.  **开始签到**:
    *   点击 **“开始”** 按钮。
    *   观察日志区域，脚本将自动执行获取 TBS、获取关注列表、执行签到等操作。

## ⚙️ 获取 BDUSS 方法

> BDUSS 是百度账号的身份凭证，请勿泄露给他人。

1.  在 PC 浏览器登录百度贴吧。
2.  按 `F12` 打开开发者工具，切换到 `Application` (应用) -> `Cookies`。
3.  找到 `tieba.baidu.com`，在右侧列表中找到名为 `BDUSS` 的项，复制其 Value 即可。

## ❓ 常见问题 (FAQ)

**Q: 为什么显示“获取 tbs 失败”？**  
A: 通常是因为 BDUSS 无效或已过期。请重新提取最新的 BDUSS 并保存。

**Q: 签到速度为什么变慢了？**  
A: 当触发百度服务端的“一键签到”限速（错误码 340011）时，脚本会自动切换为逐个签到模式，为了防止封禁，每个贴吧之间会有几百毫秒的延时。

**Q: 我的账号安全吗？**  
A: 脚本完全开源且本地运行。你的 BDUSS 仅存储在你的浏览器扩展存储中，代码中不包含任何上传数据的逻辑。

## 📜 许可证 (License)

本项目采用 [MIT License](LICENSE) 开源。

---
*Disclaimer: This script is for educational purposes only. Please use it responsibly.*
