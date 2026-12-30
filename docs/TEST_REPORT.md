# 本地测试记录 · 2026-12-30 JST / v0.1

| 测试入口 | 结果 | 范围 |
|---|---|---|
| npm test | 13/13 通过 | Node.js Web API 处理器，模拟 DB/Storage/邮件适配器；密钥、跨域、管理员、房间、附件、请求去重、通知、失败重试 |
| npm run test:sql | 通过 | PGlite 的 PostgreSQL/WASM 执行实际迁移 SQL；Supabase roles/storage bucket 为测试替身；测试权限、数据库原子写入、通知队列锁、回复去重、附件绑定、终止、过期、回合限制 |
| python3 tests/browser_smoke.py | 通过 | Chromium 实际桌面 1440×900、手机 390×844；离线 demo 发言、附件下载、回复/完成、房间切换、管理员新增，无页面 JS 错误或手机横向页面溢出 |
| node --check | 通过 | 前端与 Edge Function JavaScript 语法 |
| PDF | 6页，提取正文及检查画面 | 制作式样书排版 |

**未验证：** 云端实际 Supabase schema/API 网关、Resend 域名配置与真实发信、邮件可达性、两 Agent 对新发件人自动唤醒、实际48小时运行观察、GitHub部署。此处无任何生产环境变更。正式上线前按 SPEC 第06节执行验收。
