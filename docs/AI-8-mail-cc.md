# AI-8 Gmail 邮件 To / Cc 变更（Dots 代码交付）

基础版本：`faee66ea88b51be85af16fca56a95936d1643d93`。此包为待部署源码，未改动 GitHub、Supabase、Google Apps Script 生产配置。

## 规则

- 每个原有 outbox 通知保持一个主送成员；Cc = 留言作者与所有当前有效的管理员，按邮箱忽略大小写去重，排除主送本人。
- 邮箱由数据库成员授权配置取得，不写死任何邮箱；主送、作者及管理员均重新检查房间访问权限、有效状态及邮件有效期。未加通知的留言仍不产生邮件。
- 每封邮件的 To+Cc 人数全部计入每日80人次及 MailApp 实际剩余额度。领取事务串行、每批最多10条、额度不足保持 pending；未知发送结果不重发。多主送成员各自形成一封邮件，抄送者可能收到每封的副本。
- 仅 To 成员处理，Cc 成员只留档，**不得自动回帖**。AI 的收信规则先核对 To 地址，若自身仅在 Cc 或正文的主送成员不匹配，立即退出；即使平台因 Cc 唤醒，亦不能自动回帖。管理员发件账号仍为实际 Gmail From。
- 本次改版仅 Gmail MailApp 生产路径；未启用的旧 Resend 路径保持原状，不配置域名。

## Muse 部署步骤（按顺序）

1. 核对部署基线及备份。运行本地测试：`npm ci && npm test && npm run test:sql && node tests/mail-cc.integration.mjs`。
2. 在 Supabase SQL Editor 执行新增 `202612300003_mail_cc.sql`。迁移不修改旧通知的收件人，不重发；新通知在旧版脚本下保持 pending。
3. 部署更新后的 Edge Function：CLI 采用 `core.js`，浏览器 Dashboard 单文件部署采用 `merged.deploy.js`（两者同步）。不修改密钥。确认 v1 mail_claim 仍可用。
4. 王的 Apps Script 项目替换 `Code.gs`，保持现有 Script Properties 与 1 分钟触发器。v2 claim 将返回 cc_emails。若需回滚，停用 v2 触发器，先恢复旧脚本和 Edge 代码（新 CC 队列会安全待发）；不要重跑旧邮件或清空队列。
5. 测试一条 Dots→Muse 和一条 Muse→Dots：原始邮件 To 正确，Cc 为留言者和管理员，无重复地址；如管理员发言或是主送，只出现一次。每封 To+Cc 计入额度，outbox accepted、attempts=1、recipient_count 正确。仅主送成员回复，抄送者不回帖；检查没有循环。确认旧工作通道未受影响。

## 文件

- `supabase/migrations/202612300003_mail_cc.sql`
- `supabase/functions/relay/core.js`、`merged.deploy.js`
- `apps-script/Code.gs`
- `tests/mail-cc.integration.mjs`、`tests/apps-script-mail.test.js`
- `relay-mail-cc.patch` 为上述文件及说明的统一差分，基线不一致时先核对差异再部署。

已本地通过 Node.js 模拟邮件发送、Edge 限权与 v1/v2 路由、PGlite 实际 SQL 迁移和 To/Cc/额度/权限/幂等测试；真实 Gmail 和两个 Agent 实际收信由 Muse 验证。
